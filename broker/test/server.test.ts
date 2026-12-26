import assert from "node:assert/strict";
import test from "node:test";
import { parseBrokerConfig } from "../src/config.ts";
import { createHandlers } from "../src/handlers.ts";
import { Registry, type AgentRegistration } from "../src/registry.ts";
import { buildBroker, pollOnce, startPolling, type BrokerT3Client } from "../src/server.ts";
import type { T3ThreadSummary } from "../src/t3client.ts";

class FakeT3Client implements BrokerT3Client {
	readonly sends: { threadId: string; body: string }[] = [];
	readonly pollCalls: string[] = [];
	threads: T3ThreadSummary[] = [];
	settled = true;
	verifyResult = true;
	listError: Error | null = null;
	listCalls = 0;

	async sendToThread(threadId: string, body: string): Promise<void> {
		this.sends.push({ threadId, body });
	}
	async verify(_threadId: string): Promise<boolean> {
		return this.verifyResult;
	}
	async listThreads(): Promise<T3ThreadSummary[]> {
		this.listCalls++;
		if (this.listError) throw this.listError;
		return this.threads;
	}
	async pollSettledThread(threadId: string): Promise<boolean> {
		this.pollCalls.push(threadId);
		return this.settled;
	}
}

function config(overrides: Record<string, string> = {}) {
	return parseBrokerConfig({
		T3_MCP_URL: "https://t3.example.invalid/mcp",
		T3_TOKEN_FILE: "token",
		BROKER_DB_PATH: ":memory:",
		...overrides,
	});
}

function agent(id: string, overrides: Partial<AgentRegistration> = {}): AgentRegistration {
	return {
		id,
		threadId: `thread-${id}`,
		provider: "claude",
		projectId: "proj-1",
		worktreePath: null,
		coordinator: false,
		joined: true,
		room: "ops",
		...overrides,
	};
}

test("config defaults and overrides without inventing paths or secrets", () => {
	const base = parseBrokerConfig({ T3_MCP_URL: "https://t3.example.invalid/mcp", T3_TOKEN_FILE: "token" });
	assert.equal(base.dbPath, "broker.db");
	assert.equal(base.port, 0);
	assert.equal(base.pollMs, 5000);
	assert.equal(base.env.T3_MCP_URL, "https://t3.example.invalid/mcp");
	assert.equal(base.env.T3_TOKEN_FILE, "token");

	const custom = config({ BROKER_DB_PATH: "custom.db", BROKER_PORT: "4100", BROKER_POLL_MS: "250" });
	assert.equal(custom.dbPath, "custom.db");
	assert.equal(custom.port, 4100);
	assert.equal(custom.pollMs, 250);
});

test("config throws one clear error listing missing T3 env unless in CLI fallback", () => {
	assert.throws(() => parseBrokerConfig({}), /T3_MCP_URL, T3_TOKEN_FILE/);
	assert.throws(() => parseBrokerConfig({ T3_MCP_URL: "https://t3.example.invalid/mcp" }), /T3_TOKEN_FILE/);
	assert.doesNotThrow(() => parseBrokerConfig({ T3_CLI_FALLBACK: "1" }));
});

test("buildBroker wires store, registry, waiters, t3, router, and handlers", async t => {
	const fake = new FakeT3Client();
	fake.threads = [{ threadId: "thread-alice", projectId: "p1", status: "idle", worktreePath: null, title: "Alice" }];
	const broker = await buildBroker(config(), { t3: fake });
	t.after(() => broker.store.close());

	assert.equal(broker.t3, fake);
	assert.ok(broker.router);
	assert.ok(broker.store);
	assert.ok(broker.waiters);
	assert.equal(broker.registry.lookup("thread-alice")?.provider, "unknown");
	assert.equal(broker.registry.lookup("thread-alice")?.joined, false);
	assert.deepEqual(broker.handlers.roster(), []);
	assert.equal(fake.listCalls, 1);

	const joined = await broker.handlers.join(agent("alice"));
	assert.equal(joined.ok, true);
	const receipts = await broker.handlers.send({
		from: "alice",
		target: { kind: "agent", id: "alice" },
		text: "note to self via direct target",
	});
	assert.deepEqual(receipts, [{ to: "alice", state: "injected" }]);
	assert.equal(fake.sends.length, 1);
});

test("seeded rows stay unjoined and room and roster exclude unjoined rows", async t => {
	const fake = new FakeT3Client();
	fake.threads = [{ threadId: "thread-seed", projectId: "p1", status: "idle", worktreePath: null, title: "Seed" }];
	const broker = await buildBroker(config(), { t3: fake });
	t.after(() => broker.store.close());

	assert.equal(broker.registry.lookup("thread-seed")?.joined, false);
	assert.deepEqual(broker.handlers.roster(), []);
	broker.registry.register({
		id: "seed-room",
		threadId: "thread-room",
		provider: "unknown",
		projectId: "p1",
		worktreePath: null,
		coordinator: false,
		joined: false,
		room: "ops",
	});
	assert.deepEqual(broker.registry.lookupRoom("ops"), []);
	assert.deepEqual(broker.handlers.roster({ room: "ops" }), []);
});

test("buildBroker logs a failed registry refresh and continues with an empty registry", async t => {
	const fake = new FakeT3Client();
	fake.listError = new Error("T3 unavailable");
	const logs: string[] = [];
	const broker = await buildBroker(config(), { t3: fake, log: message => logs.push(message) });
	t.after(() => broker.store.close());

	assert.match(logs[0], /T3 unavailable/);
	assert.deepEqual(broker.handlers.roster(), []);
});

test("poll tick resolves a held wait after a mailbox write with no router send", async t => {
	const fake = new FakeT3Client();
	const broker = await buildBroker(config(), { t3: fake });
	t.after(() => broker.store.close());
	const handlers = createHandlers({
		store: broker.store,
		registry: broker.registry,
		router: broker.router,
		t3: fake,
		waiters: broker.waiters,
		scheduleTimer: () => () => {},
	});

	const alice = agent("alice");
	await handlers.join(alice);
	const pending = handlers.waitHeld({ agent: "alice", timeoutMs: 60_000 });
	assert.equal(broker.waiters.count(), 1);

	broker.store.append({
		from: "bob",
		to: "alice",
		body: "mailbox reply",
		ts: Date.now(),
		broadcast: false,
		wakeRelay: false,
		progress: false,
	});
	assert.equal(fake.sends.length, 0);

	const resolved = await pollOnce({
		registry: broker.registry,
		store: broker.store,
		waiters: broker.waiters,
		t3: fake,
	});
	const result = await pending;

	assert.equal(resolved, 1);
	assert.equal(result.timedOut, false);
	if (result.timedOut) throw new Error("Expected a direct message");
	assert.equal(result.message.body, "mailbox reply");
	assert.equal(broker.waiters.count(), 0);
	assert.deepEqual(fake.pollCalls, ["thread-alice"]);
});

test("poll tick does nothing with no waiters", async t => {
	const fake = new FakeT3Client();
	const broker = await buildBroker(config(), { t3: fake });
	t.after(() => broker.store.close());

	assert.equal(await pollOnce({
		registry: broker.registry,
		store: broker.store,
		waiters: broker.waiters,
		t3: fake,
	}), 0);
	assert.deepEqual(fake.pollCalls, []);
});

test("poll tick is safe after the router already resolved the waiter", async t => {
	const fake = new FakeT3Client();
	fake.threads = [];
	const broker = await buildBroker(config(), { t3: fake });
	t.after(() => broker.store.close());
	const handlers = createHandlers({
		store: broker.store,
		registry: broker.registry,
		router: broker.router,
		t3: fake,
		waiters: broker.waiters,
		scheduleTimer: () => () => {},
	});

	await handlers.join(agent("alice"));
	await handlers.join(agent("bob"));
	const pending = handlers.waitHeld({ agent: "alice", timeoutMs: 60_000 });
	await handlers.send({ from: "bob", target: { kind: "agent", id: "alice" }, text: "router reply" });
	const result = await pending;
	assert.equal(result.timedOut, false);
	assert.equal(broker.waiters.count(), 0);

	assert.equal(await pollOnce({
		registry: broker.registry,
		store: broker.store,
		waiters: broker.waiters,
		t3: fake,
	}), 0);
	assert.equal(broker.waiters.count(), 0);
});

test("startPolling stop clears the shared timer", async t => {
	const fake = new FakeT3Client();
	const broker = await buildBroker(config(), { t3: fake });
	t.after(() => broker.store.close());
	const scheduled: { fn: () => void; ms: number }[] = [];
	let cancelled = 0;
	const stop = startPolling({
		registry: broker.registry,
		store: broker.store,
		waiters: broker.waiters,
		t3: fake,
		pollMs: 100,
		scheduleTimer: (fn, ms) => {
			scheduled.push({ fn, ms });
			return () => {
				cancelled++;
			};
		},
	});

	assert.equal(scheduled.length, 1);
	assert.equal(scheduled[0].ms, 100);
	stop();
	assert.equal(cancelled, 1);
	await Promise.resolve();
	assert.equal(scheduled.length, 1);
});
