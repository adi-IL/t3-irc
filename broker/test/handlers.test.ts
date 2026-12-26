import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createHandlers } from "../src/handlers.ts";
import { MailboxStore } from "../src/mailbox.ts";
import { Registry, type AgentRegistration } from "../src/registry.ts";
import { Router, type T3DeliveryClient } from "../src/router.ts";
import { WaiterRegistry } from "../src/waiters.ts";

class FakeT3Client implements T3DeliveryClient {
	readonly calls: { threadId: string; body: string }[] = [];

	async sendToThread(threadId: string, body: string): Promise<void> {
		this.calls.push({ threadId, body });
	}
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

function setup(t: TestContext) {
	const store = new MailboxStore(":memory:");
	t.after(() => store.close());
	const registry = new Registry();
	registry.register(agent("alice", { coordinator: true }));
	registry.register(agent("bob"));
	registry.register(agent("carol", { provider: "codex" }));
	registry.register(agent("dave", { room: "other" }));
	const t3 = new FakeT3Client();
	const waiters = new WaiterRegistry();
	const router = new Router({ store, registry, t3, waiters });
	const verifier = {
		verified: true,
		async verify(_threadId: string) {
			return this.verified;
		},
	};
	return {
		store,
		registry,
		t3,
		waiters,
		verifier,
		handlers: createHandlers({ store, registry, router, t3: verifier, waiters }),
	};
}

test("irc_join verifies the thread, registers the agent, and returns the registration", async t => {
	const { handlers, verifier } = setup(t);
	const erin = agent("erin", { provider: "omp", worktreePath: "/work/erin", room: "ops" });

	const joined = await handlers.join(erin);

	assert.deepEqual(joined, { ok: true, registration: { ...erin, joined: true } });
	assert.deepEqual(handlers.roster().find(entry => entry.id === "erin"), erin);
	assert.deepEqual(handlers.roster({ room: "ops" }).find(entry => entry.id === "erin"), erin);
	assert.equal(verifier.verified, true);
});

test("irc_join refuses an unverified thread id without listing the agent", async t => {
	const { handlers, verifier } = setup(t);
	verifier.verified = false;
	const erin = agent("erin");

	const joined = await handlers.join(erin);

	assert.equal(joined.ok, false);
	if (joined.ok) throw new Error("Expected a failed registration");
	assert.match(joined.error, /thread-erin/);
	assert.equal(handlers.roster().find(entry => entry.id === "erin"), undefined);
});

test("irc_send returns the router receipts and writes the recipient mailbox", async t => {
	const { store, t3, handlers } = setup(t);

	const receipts = await handlers.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "task note",
	});

	assert.deepEqual(receipts, [{ to: "bob", state: "injected" }]);
	assert.deepEqual(t3.calls, [{ threadId: "thread-bob", body: "alice: task note" }]);
	assert.equal(store.getMailbox("bob")[0].body, "task note");
});

test("irc_roster returns all registered agents or the members of one room", t => {
	const { handlers } = setup(t);

	assert.deepEqual(
		handlers.roster().map(entry => entry.id),
		["alice", "bob", "carol", "dave"],
	);
	assert.deepEqual(
		handlers.roster({ room: "ops" }).map(entry => entry.id),
		["alice", "bob", "carol"],
	);
	assert.deepEqual(
		handlers.roster({ room: "other" }).map(entry => entry.id),
		["dave"],
	);
});

test("irc_wait returns the next direct message after a cursor and skips progress and broadcast", async t => {
	const { handlers } = setup(t);

	await handlers.send({ from: "alice", target: { kind: "agent", id: "bob" }, text: "first" });
	await handlers.send({
		from: "carol",
		target: { kind: "agent", id: "bob" },
		text: "working on it",
		progress: true,
	});
	await handlers.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "standup",
		broadcast: true,
	});

	const first = handlers.wait({ agent: "bob" });
	assert.equal(first.timedOut, false);
	if (first.timedOut) throw new Error("Expected a direct message");
	assert.equal(first.message.body, "first");

	const idle = handlers.wait({ agent: "bob", after: first.cursor });
	assert.deepEqual(idle, { timedOut: true, mailboxTail: [], cursor: first.cursor });

	await handlers.send({ from: "alice", target: { kind: "agent", id: "bob" }, text: "second" });
	const second = handlers.wait({ agent: "bob", after: first.cursor });
	assert.equal(second.timedOut, false);
	if (second.timedOut) throw new Error("Expected a direct message");
	assert.equal(second.message.body, "second");
	assert.equal(second.message.from, "alice");
});

test("irc_wait filters by sender and returns a timeout result when no match exists", async t => {
	const { handlers } = setup(t);

	await handlers.send({ from: "carol", target: { kind: "agent", id: "bob" }, text: "from carol" });
	const noMatch = handlers.wait({ agent: "bob", from: "alice" });
	assert.deepEqual(noMatch, { timedOut: true, mailboxTail: [], cursor: null });

	await handlers.send({ from: "alice", target: { kind: "agent", id: "bob" }, text: "from alice" });
	const match = handlers.wait({ agent: "bob", from: "alice" });
	assert.equal(match.timedOut, false);
	if (match.timedOut) throw new Error("Expected a direct message");
	assert.equal(match.message.body, "from alice");
});

test("irc_history reads by agent and by pair, and directOnly removes progress and broadcast", async t => {
	const { handlers } = setup(t);

	await handlers.send({ from: "alice", target: { kind: "agent", id: "bob" }, text: "one" });
	await handlers.send({ from: "carol", target: { kind: "agent", id: "bob" }, text: "two" });
	await handlers.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "progress",
		progress: true,
	});
	await handlers.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "standup",
		broadcast: true,
	});

	assert.deepEqual(
		handlers.history({ kind: "pair", first: "alice", second: "bob" }).map(m => m.body),
		["one", "progress", "standup"],
	);
	assert.deepEqual(
		handlers.history({ kind: "pair", first: "alice", second: "bob", directOnly: true }).map(m => m.body),
		["one"],
	);
	assert.deepEqual(
		handlers.history({ kind: "agent", agent: "bob" }).map(m => m.body),
		["one", "two", "progress", "standup"],
	);
	assert.deepEqual(
		handlers.history({ kind: "agent", agent: "bob", directOnly: true }).map(m => m.body),
		["one", "two"],
	);
});
