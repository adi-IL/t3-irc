import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseBrokerConfig } from "../src/config.ts";
import { createMcpServer } from "../src/mcp.ts";
import type { DeliveryMode } from "../src/router.ts";
import { buildBroker, type BrokerT3Client } from "../src/server.ts";
import type { T3ThreadSummary } from "../src/t3client.ts";

class FakeT3Client implements BrokerT3Client {
	readonly sends: { threadId: string; body: string; mode?: DeliveryMode }[] = [];

	async sendToThread(threadId: string, body: string, mode?: DeliveryMode): Promise<void> {
		this.sends.push({ threadId, body, mode });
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
	const server = createMcpServer(broker);
	const client = new Client({ name: "mcp-test", version: "0.1.0" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	t.after(async () => {
		await client.close();
		await server.close();
		broker.store.close();
	});
	return { fake, broker, client };
}

test("MCP server lists exactly the five broker tools", async t => {
	const { client } = await setup(t);
	const { tools } = await client.listTools();

	assert.deepEqual(
		tools.map(tool => tool.name).sort(),
		["irc_history", "irc_join", "irc_roster", "irc_send", "irc_wait"],
	);
	const send = tools.find(tool => tool.name === "irc_send");
	assert.deepEqual(
		(send?.inputSchema as { properties: { delivery: { enum: string[] } } }).properties.delivery.enum,
		["steer", "queue"],
	);
	assert.match(send?.description ?? "", /steer is the default/);
});

test("MCP irc_roster description lists joined agents", async t => {
	const { client } = await setup(t);
	const { tools } = await client.listTools();
	const roster = tools.find(tool => tool.name === "irc_roster");

	assert.match(roster?.description ?? "", /joined agents/i);
	assert.doesNotMatch(roster?.description ?? "", /registered agents/i);
});

test("MCP round trip registers both agents, sends, and resolves a held wait", async t => {
	const { fake, client } = await setup(t);

	const joinAlice = await client.callTool({ name: "irc_join", arguments: agent("alice", true) });
	assert.equal(joinAlice.isError, undefined);
	assert.deepEqual(JSON.parse(textOf(joinAlice)), { ok: true, registration: { ...agent("alice", true), joined: true } });

	const joinBob = await client.callTool({ name: "irc_join", arguments: agent("bob") });
	assert.equal(joinBob.isError, undefined);
	assert.equal(JSON.parse(textOf(joinBob)).ok, true);

	const roster = await client.callTool({ name: "irc_roster", arguments: {} });
	assert.deepEqual(
		JSON.parse(textOf(roster)).map((entry: { id: string }) => entry.id),
		["alice", "bob"],
	);

	const pending = client.callTool({
		name: "irc_wait",
		arguments: { agent: "bob", timeoutMs: 60_000 },
	});
	await Promise.resolve();

	const send = await client.callTool({
		name: "irc_send",
		arguments: {
			from: "alice",
			target: { kind: "agent", id: "bob" },
			text: "hello bob",
		},
	});
	assert.deepEqual(JSON.parse(textOf(send)), [{ to: "bob", state: "injected" }]);
	assert.deepEqual(fake.sends, [{ threadId: "thread-bob", body: "alice: hello bob", mode: "steer" }]);

	const wait = await pending;
	assert.equal(wait.isError, undefined);
	const result = JSON.parse(textOf(wait));
	assert.equal(result.timedOut, false);
	assert.equal(result.message.from, "alice");
	assert.equal(result.message.body, "hello bob");
	assert.equal(result.cursor, result.message.id);

	const history = await client.callTool({
		name: "irc_history",
		arguments: { kind: "pair", first: "alice", second: "bob" },
	});
	assert.equal(JSON.parse(textOf(history)).length, 1);
});

test("MCP rejects caller-supplied joined and lists joined agents only in roster", async t => {
	const { broker, client } = await setup(t);
	await client.callTool({ name: "irc_join", arguments: agent("alice") });
	broker.registry.register({
		id: "seed",
		threadId: "thread-seed",
		provider: "unknown",
		projectId: "p1",
		worktreePath: null,
		coordinator: false,
		joined: false,
		room: "seed-only",
	});

	const rejected = await client.callTool({ name: "irc_join", arguments: { ...agent("bob"), joined: true } });
	assert.equal(rejected.isError, true);
	assert.match(textOf(rejected), /joined must not be supplied by the caller/);

	const roster = await client.callTool({ name: "irc_roster", arguments: {} });
	assert.deepEqual(
		JSON.parse(textOf(roster)).map((entry: { id: string }) => entry.id),
		["alice"],
	);
	const roomRoster = await client.callTool({ name: "irc_roster", arguments: { room: "seed-only" } });
	assert.deepEqual(JSON.parse(textOf(roomRoster)), []);
});

test("MCP tool errors return isError true with the message", async t => {
	const { client } = await setup(t);

	const unknown = await client.callTool({ name: "irc_missing", arguments: {} });
	assert.equal(unknown.isError, true);
	assert.match(textOf(unknown), /Unknown tool: irc_missing/);

	const bad = await client.callTool({ name: "irc_send", arguments: { from: "alice" } });
	assert.equal(bad.isError, true);
	assert.match(textOf(bad), /target must be an object/);

	const badDelivery = await client.callTool({
		name: "irc_send",
		arguments: {
			from: "alice",
			target: { kind: "agent", id: "bob" },
			text: "hello",
			delivery: "auto",
		},
	});
	assert.equal(badDelivery.isError, true);
	assert.match(textOf(badDelivery), /delivery must be "steer" or "queue"/);
});

test("MCP irc_send with delivery queue passes queue to the T3 client", async t => {
	const { fake, client } = await setup(t);
	await client.callTool({ name: "irc_join", arguments: agent("alice") });
	await client.callTool({ name: "irc_join", arguments: agent("bob") });

	const send = await client.callTool({
		name: "irc_send",
		arguments: {
			from: "alice",
			target: { kind: "agent", id: "bob" },
			text: "queued note",
			delivery: "queue",
		},
	});
	assert.deepEqual(JSON.parse(textOf(send)), [{ to: "bob", state: "injected" }]);
	assert.deepEqual(fake.sends, [{ threadId: "thread-bob", body: "alice: queued note", mode: "queue" }]);
});
