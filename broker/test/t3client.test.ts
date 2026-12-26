import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Registry, type AgentRegistration } from "../src/registry.ts";
import { T3Client, T3_TIMEOUT_MS, refreshRegistryFromT3 } from "../src/t3client.ts";

const MCP_URL = "https://t3.example.invalid/mcp";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function toolResult(payload: unknown): Response {
	return jsonResponse({
		jsonrpc: "2.0",
		id: 1,
		result: {
			content: [{ type: "text", text: JSON.stringify(payload) }],
			structuredContent: payload,
		},
	});
}

type FetchCall = { url: string; init?: RequestInit };

function initResponse(): Response {
	return new Response(JSON.stringify({
		jsonrpc: "2.0",
		id: 1,
		result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake", version: "1" } },
	}), {
		status: 200,
		headers: { "Content-Type": "application/json", "mcp-session-id": "session-123" },
	});
}

class FakeFetch {
	readonly calls: FetchCall[] = [];
	toolNext: (call: FetchCall) => Promise<Response> | Response = () => toolResult({});

	async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
		const call = { url: String(input), init };
		this.calls.push(call);
		const body = JSON.parse(init?.body as string) as { method?: string };
		if (body.method === "initialize") return initResponse();
		return this.toolNext(call);
	}
}

function toolCalls(fake: FakeFetch): FetchCall[] {
	return fake.calls.filter(call => {
		const body = JSON.parse(call.init?.body as string) as { method?: string };
		return body.method === "tools/call";
	});
}

type CliCall = { command: string; args: string[]; timeoutMs: number };

class FakeCliRunner {
	readonly calls: CliCall[] = [];
	next: (command: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; stderr: string }> =
		async () => ({ stdout: "", stderr: "" });

	async run(command: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
		this.calls.push({ command, args, timeoutMs });
		return this.next(command, args, timeoutMs);
	}
}

function envWithToken(t: TestContext, token = "oauth-token", overrides: Record<string, string> = {}) {
	const dir = mkdtempSync(join(tmpdir(), "t3-irc-token-"));
	const tokenPath = join(dir, "token");
	writeFileSync(tokenPath, `${token}\n`);
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return {
		T3_MCP_URL: MCP_URL,
		T3_TOKEN_FILE: tokenPath,
		...overrides,
	};
}

function clientWith(env: NodeJS.ProcessEnv, fake: FakeFetch, cli = new FakeCliRunner(), timeoutMs = T3_TIMEOUT_MS) {
	return new T3Client({
		env,
		timeoutMs,
		fetchImpl: (input, init) => fake.fetch(input, init),
		cliRunner: (command, args, ms) => cli.run(command, args, ms),
	});
}

test("sendToThread posts JSON-RPC t3_thread_send with the bearer token and message", async t => {
	const fake = new FakeFetch();
	const client = clientWith(envWithToken(t), fake);

	await client.sendToThread("thread-bob", "alice: hello bob");

	assert.equal(fake.calls.length, 2);
	assert.equal(JSON.parse(fake.calls[0].init?.body as string).method, "initialize");
	const call = toolCalls(fake)[0];
	assert.equal(call.url, MCP_URL);
	assert.equal(call.init?.method, "POST");
	assert.equal((call.init?.headers as Record<string, string>).Authorization, "Bearer oauth-token");
	assert.equal((call.init?.headers as Record<string, string>)["Mcp-Session-Id"], "session-123");
	assert.deepEqual(JSON.parse(call.init?.body as string), {
		jsonrpc: "2.0",
		id: 2,
		method: "tools/call",
		params: {
			name: "t3_thread_send",
			arguments: { threadId: "thread-bob", message: "alice: hello bob", mode: "steer" },
		},
	});
});

test("HTTP 500 throws an error that the router records as failed", async t => {
	const fake = new FakeFetch();
	fake.toolNext = () => jsonResponse({ error: "server down" }, 500);
	const client = clientWith(envWithToken(t), fake);

	await assert.rejects(client.sendToThread("thread-bob", "hello"), /T3 HTTP 500.*server down/);
});

test("JSON-RPC error throws with the error message", async t => {
	const fake = new FakeFetch();
	fake.toolNext = () => jsonResponse({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Unknown thread" } });
	const client = clientWith(envWithToken(t), fake);

	await assert.rejects(client.sendToThread("thread-bob", "hello"), /T3 JSON-RPC error -32602: Unknown thread/);
});

test("timeout throws after the configured window", async t => {
	const fake = new FakeFetch();
	fake.toolNext = call => new Promise<Response>((_, reject) => {
		call.init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
	});
	const client = clientWith(envWithToken(t), fake, new FakeCliRunner(), 5);

	await assert.rejects(client.sendToThread("thread-bob", "hello"), /T3 request timed out after 5ms/);
	assert.equal(toolCalls(fake)[0].init?.signal?.aborted, true);
});

test("missing token file throws before any fetch call", async t => {
	const env = envWithToken(t);
	const fake = new FakeFetch();
	const client = clientWith({ ...env, T3_TOKEN_FILE: join(env.T3_TOKEN_FILE, "missing") }, fake);

	await assert.rejects(client.sendToThread("thread-bob", "hello"), /T3 token file unavailable/);
	assert.equal(fake.calls.length, 0);
});

test("CLI fallback passes hostile text as one argument array element", async t => {
	const fakeFetch = new FakeFetch();
	const cli = new FakeCliRunner();
	const client = clientWith(envWithToken(t, "oauth-token", { T3_CLI_FALLBACK: "1" }), fakeFetch, cli);
	const hostile = "hi; rm -rf / && $(whoami) | tee --flag";

	await client.sendToThread("thread-bob", `alice: ${hostile}`);

	assert.deepEqual(cli.calls, [{
		command: "t3",
		args: ["thread", "send", "thread-bob", `alice: ${hostile}`],
		timeoutMs: T3_TIMEOUT_MS,
	}]);
	assert.equal(fakeFetch.calls.length, 0);
});

test("verify returns true when T3 confirms the thread id and false otherwise", async t => {
	const fake = new FakeFetch();
	const client = clientWith(envWithToken(t), fake);

	fake.toolNext = () => toolResult({ thread: { threadId: "thread-bob", status: "running" } });
	assert.equal(await client.verify("thread-bob"), true);
	assert.equal(JSON.parse(toolCalls(fake)[0].init?.body as string).params.name, "t3_thread_read");
	assert.deepEqual(JSON.parse(toolCalls(fake)[0].init?.body as string).params.arguments, { threadId: "thread-bob" });

	fake.toolNext = () => toolResult({ threadId: "other-thread" });
	assert.equal(await client.verify("thread-bob"), false);

	fake.toolNext = () => jsonResponse({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "no such thread" } });
	assert.equal(await client.verify("thread-bob"), false);
});

test("verify reads an SSE MCP response", async t => {
	const fake = new FakeFetch();
	fake.toolNext = () => new Response(
		'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"threadId":"thread-bob"}}}\n\n',
		{ status: 200, headers: { "Content-Type": "text/event-stream" } },
	);
	const client = clientWith(envWithToken(t), fake);

	assert.equal(await client.verify("thread-bob"), true);
});

test("listThreads maps T3 thread rows into summaries", async t => {
	const fake = new FakeFetch();
	fake.toolNext = () => toolResult({
		threads: [
			{ threadId: "t1", projectId: "p1", status: "running", worktreePath: "/work/1", title: "One" },
			{ threadId: "t2" },
		],
	});
	const client = clientWith(envWithToken(t), fake);

	assert.deepEqual(await client.listThreads(), [
		{ threadId: "t1", projectId: "p1", status: "running", worktreePath: "/work/1", title: "One" },
		{ threadId: "t2", projectId: null, status: null, worktreePath: null, title: null },
	]);
	assert.equal(JSON.parse(toolCalls(fake)[0].init?.body as string).params.name, "t3_thread_list");
	assert.deepEqual(JSON.parse(toolCalls(fake)[0].init?.body as string).params.arguments, { allProjects: true });
});

test("refreshRegistryFromT3 merges live threads and preserves broker owned fields", async t => {
	const registry = new Registry();
	const alice: AgentRegistration = {
		id: "alice",
		threadId: "thread-alice",
		provider: "claude",
		projectId: "old-project",
		worktreePath: null,
		coordinator: true,
		joined: true,
		room: "ops",
	};
	registry.register(alice);
	const fake = new FakeFetch();
	fake.toolNext = () => toolResult({
		threads: [
			{ threadId: "thread-alice", projectId: "live-project", worktreePath: "/live/alice" },
			{ threadId: "thread-new", projectId: "live-project" },
		],
	});
	const client = clientWith(envWithToken(t), fake);

	const merged = await refreshRegistryFromT3(registry, client);

	assert.equal(merged.length, 2);
	assert.deepEqual(registry.lookup("alice"), {
		...alice,
		projectId: "live-project",
		worktreePath: "/live/alice",
	});
	assert.deepEqual(registry.lookup("thread-new"), {
		id: "thread-new",
		threadId: "thread-new",
		provider: "unknown",
		projectId: "live-project",
		worktreePath: null,
		coordinator: false,
		joined: false,
	});
	assert.deepEqual(registry.listJoined(), [registry.lookup("alice")]);
});

test("steer mode reaches t3_thread_send and succeeds", async t => {
	const fake = new FakeFetch();
	const client = clientWith(envWithToken(t), fake);

	await client.sendToThread("thread-bob", "alice: hello", "steer");

	const calls = toolCalls(fake);
	assert.equal(calls.length, 1);
	assert.deepEqual(JSON.parse(calls[0].init?.body as string).params.arguments, {
		threadId: "thread-bob",
		message: "alice: hello",
		mode: "steer",
	});
});

test("steer with no steerable run falls back to queue once", async t => {
	const fake = new FakeFetch();
	let callIndex = 0;
	fake.toolNext = () => {
		callIndex++;
		if (callIndex === 1) {
			return jsonResponse({
				jsonrpc: "2.0",
				id: 2,
				error: { code: -32602, message: "Thread thread-bob has no running turn that can be steered." },
			});
		}
		return toolResult({});
	};
	const client = clientWith(envWithToken(t), fake);

	await client.sendToThread("thread-bob", "alice: hello", "steer");

	const calls = toolCalls(fake);
	assert.equal(calls.length, 2);
	assert.deepEqual(
		calls.map(call => JSON.parse(call.init?.body as string).params.arguments.mode),
		["steer", "queue"],
	);
});

test("queue mode sends queue only", async t => {
	const fake = new FakeFetch();
	const client = clientWith(envWithToken(t), fake);

	await client.sendToThread("thread-bob", "alice: hello", "queue");

	const calls = toolCalls(fake);
	assert.equal(calls.length, 1);
	assert.deepEqual(JSON.parse(calls[0].init?.body as string).params.arguments, {
		threadId: "thread-bob",
		message: "alice: hello",
		mode: "queue",
	});
});

test("CLI fallback ignores delivery mode", async t => {
	const fakeFetch = new FakeFetch();
	const cli = new FakeCliRunner();
	const client = clientWith(envWithToken(t, "oauth-token", { T3_CLI_FALLBACK: "1" }), fakeFetch, cli);

	await client.sendToThread("thread-bob", "alice: hello", "queue");

	assert.deepEqual(cli.calls, [{
		command: "t3",
		args: ["thread", "send", "thread-bob", "alice: hello"],
		timeoutMs: T3_TIMEOUT_MS,
	}]);
	assert.equal(fakeFetch.calls.length, 0);
});
