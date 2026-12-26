import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { parseBrokerConfig } from "../src/config.ts";
import { createHttpServer } from "../src/http.ts";
import { buildBroker, type BrokerT3Client } from "../src/server.ts";
import type { T3ThreadSummary } from "../src/t3client.ts";

class FakeT3Client implements BrokerT3Client {
	readonly sends: { threadId: string; body: string }[] = [];

	async sendToThread(threadId: string, body: string): Promise<void> {
		this.sends.push({ threadId, body });
	}
	async verify(_threadId: string): Promise<boolean> {
		return true;
	}
	async listThreads(): Promise<T3ThreadSummary[]> {
		return [];
	}
	async pollSettledThread(_threadId: string): Promise<boolean> {
		return false;
	}
}

function agent(id: string, coordinator = false) {
	return {
		id,
		threadId: `thread-${id}`,
		provider: "claude",
		projectId: "proj-1",
		worktreePath: null,
		coordinator,
		room: "ops",
	};
}

function textOf(result: { content?: { type: string; text?: string }[] }): string {
	return result.content?.find(item => item.type === "text")?.text ?? "";
}

async function setup(t: TestContext) {
	const fake = new FakeT3Client();
	const config = parseBrokerConfig({ BROKER_DB_PATH: ":memory:", T3_CLI_FALLBACK: "1" });
	const broker = await buildBroker(config, { t3: fake });
	const http = createHttpServer(broker, config);
	await new Promise<void>(resolve => http.server.listen(0, "127.0.0.1", resolve));
	const address = http.server.address() as AddressInfo;
	const url = `http://127.0.0.1:${address.port}/mcp`;
	t.after(async () => {
		await http.close();
		broker.store.close();
	});
	return { fake, broker, url };
}

async function connect(t: TestContext, url: string): Promise<Client> {
	const client = new Client({ name: "http-test", version: "0.1.0" });
	await client.connect(new StreamableHTTPClientTransport(new URL(url)));
	t.after(() => client.close());
	return client;
}

test("config exposes loopback host and allowed hosts defaults", () => {
	const config = parseBrokerConfig({ T3_CLI_FALLBACK: "1" });
	assert.equal(config.host, "127.0.0.1");
	assert.deepEqual(config.allowedHosts, ["127.0.0.1", "localhost"]);
	const custom = parseBrokerConfig({ T3_CLI_FALLBACK: "1", BROKER_HOST: "127.0.0.1", BROKER_ALLOWED_HOSTS: "127.0.0.1,example.test" });
	assert.deepEqual(custom.allowedHosts, ["127.0.0.1", "example.test"]);
});

test("HTTP POST /mcp initialises a session and rejects bad paths, sessions, and JSON", async t => {
	const { url } = await setup(t);
	const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

	const init = await fetch(url, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } },
		}),
	});
	assert.equal(init.status, 200);
	const sessionId = init.headers.get("mcp-session-id");
	assert.ok(sessionId);

	const list = await fetch(url, {
		method: "POST",
		headers: { ...headers, "mcp-session-id": sessionId },
		body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
	});
	assert.equal(list.status, 200);
	const body = await list.json() as { result: { tools: { name: string }[] } };
	assert.deepEqual(
		body.result.tools.map(tool => tool.name).sort(),
		["irc_history", "irc_join", "irc_roster", "irc_send", "irc_wait"],
	);

	const unknownSession = await fetch(url, {
		method: "POST",
		headers: { ...headers, "mcp-session-id": "missing" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
	});
	assert.equal(unknownSession.status, 404);

	const badPath = await fetch(url.replace("/mcp", "/other"), {
		method: "POST",
		headers,
		body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
	});
	assert.equal(badPath.status, 404);

	const badJson = await fetch(url, { method: "POST", headers, body: "{bad" });
	assert.equal(badJson.status, 400);

	const getWithoutSession = await fetch(url, { method: "GET" });
	assert.equal(getWithoutSession.status, 405);
});

test("two HTTP MCP sessions share one broker and resolve a held wait across sessions", async t => {
	const { fake, url } = await setup(t);
	const clientA = await connect(t, url);
	const clientB = await connect(t, url);

	const joinAlice = await clientA.callTool({ name: "irc_join", arguments: agent("alice", true) });
	assert.equal(joinAlice.isError, undefined);
	const joinBob = await clientA.callTool({ name: "irc_join", arguments: agent("bob") });
	assert.equal(joinBob.isError, undefined);

	const roster = await clientB.callTool({ name: "irc_roster", arguments: {} });
	assert.deepEqual(
		JSON.parse(textOf(roster)).map((entry: { id: string }) => entry.id),
		["alice", "bob"],
	);

	const pending = clientA.callTool({
		name: "irc_wait",
		arguments: { agent: "bob", timeoutMs: 60_000 },
	});
	await Promise.resolve();

	const send = await clientB.callTool({
		name: "irc_send",
		arguments: { from: "alice", target: { kind: "agent", id: "bob" }, text: "cross session reply" },
	});
	assert.deepEqual(JSON.parse(textOf(send)), [{ to: "bob", state: "injected" }]);
	assert.deepEqual(fake.sends, [{ threadId: "thread-bob", body: "alice: cross session reply" }]);

	const wait = await pending;
	assert.equal(wait.isError, undefined);
	const result = JSON.parse(textOf(wait));
	assert.equal(result.timedOut, false);
	assert.equal(result.message.body, "cross session reply");
	assert.equal(result.cursor, result.message.id);
});
