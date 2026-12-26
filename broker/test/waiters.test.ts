import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createHandlers } from "../src/handlers.ts";
import { MailboxStore } from "../src/mailbox.ts";
import { Registry, type AgentRegistration } from "../src/registry.ts";
import { Router, type T3DeliveryClient } from "../src/router.ts";
import { WaiterRegistry } from "../src/waiters.ts";

class FakeT3Client implements T3DeliveryClient {
	async sendToThread(_threadId: string, _body: string): Promise<void> {}
	async verify(_threadId: string): Promise<boolean> {
		return true;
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
	registry.register(agent("alice"));
	registry.register(agent("bob", { coordinator: true }));
	registry.register(agent("carol", { provider: "codex" }));
	const t3 = new FakeT3Client();
	let clock = 1_700_000_000_000;
	const waiters = new WaiterRegistry(() => clock);
	const router = new Router({ store, registry, t3, now: () => clock, waiters });
	const scheduled = new Map<() => void, number>();
	const scheduleTimer = (fn: () => void, ms: number) => {
		scheduled.set(fn, ms);
		return () => scheduled.delete(fn);
	};
	const handlers = createHandlers({ store, registry, router, t3, waiters, scheduleTimer });
	return {
		store,
		registry,
		waiters,
		handlers,
		scheduled,
		advance: (ms: number) => {
			clock += ms;
		},
		fireTimers: () => {
			for (const [fn] of [...scheduled]) {
				scheduled.delete(fn);
				fn();
			}
		},
	};
}

test("waitHeld returns at once when a matching direct message exists", async t => {
	const { handlers, waiters, scheduled } = setup(t);
	await handlers.send({ from: "bob", target: { kind: "agent", id: "alice" }, text: "ready" });

	const result = await handlers.waitHeld({ agent: "alice" });

	assert.equal(result.timedOut, false);
	if (result.timedOut) throw new Error("Expected a direct message");
	assert.equal(result.message.body, "ready");
	assert.equal(waiters.count(), 0);
	assert.equal(scheduled.size, 0);
});

test("waitHeld resolves on a later direct send", async t => {
	const { handlers, waiters, scheduled } = setup(t);
	const pending = handlers.waitHeld({ agent: "alice", timeoutMs: 60_000 });
	assert.equal(waiters.count(), 1);

	await handlers.send({ from: "bob", target: { kind: "agent", id: "alice" }, text: "reply" });
	const result = await pending;

	assert.equal(result.timedOut, false);
	if (result.timedOut) throw new Error("Expected a direct message");
	assert.equal(result.message.body, "reply");
	assert.equal(result.cursor, result.message.id);
	assert.equal(waiters.count(), 0);
	assert.equal(scheduled.size, 0);
});

test("progress and broadcast messages never resolve a held wait", async t => {
	const { handlers, waiters } = setup(t);
	let settled = false;
	const pending = handlers.waitHeld({ agent: "alice", timeoutMs: 60_000 }).then(result => {
		settled = true;
		return result;
	});

	await handlers.send({
		from: "bob",
		target: { kind: "agent", id: "alice" },
		text: "working",
		progress: true,
	});
	await handlers.send({
		from: "bob",
		target: { kind: "agent", id: "alice" },
		text: "standup",
		broadcast: true,
	});
	await Promise.resolve();

	assert.equal(settled, false);
	assert.equal(waiters.count(), 1);

	await handlers.send({ from: "bob", target: { kind: "agent", id: "alice" }, text: "final" });
	const result = await pending;
	assert.equal(result.timedOut, false);
	if (result.timedOut) throw new Error("Expected a direct message");
	assert.equal(result.message.body, "final");
});

test("from filter ignores other senders then resolves for the named sender", async t => {
	const { handlers, waiters } = setup(t);
	let settled = false;
	const pending = handlers.waitHeld({ agent: "alice", from: "bob", timeoutMs: 60_000 }).then(result => {
		settled = true;
		return result;
	});

	await handlers.send({ from: "carol", target: { kind: "agent", id: "alice" }, text: "from carol" });
	await Promise.resolve();
	assert.equal(settled, false);
	assert.equal(waiters.count(), 1);

	await handlers.send({ from: "bob", target: { kind: "agent", id: "alice" }, text: "from bob" });
	const result = await pending;
	assert.equal(result.timedOut, false);
	if (result.timedOut) throw new Error("Expected a direct message");
	assert.equal(result.message.body, "from bob");
});

test("timeout returns empty mailbox tail and kept cursor, and removes the waiter", async t => {
	const { handlers, waiters, advance, fireTimers } = setup(t);
	await handlers.send({ from: "bob", target: { kind: "agent", id: "alice" }, text: "seen" });
	const seen = handlers.wait({ agent: "alice" });
	if (seen.timedOut) throw new Error("Expected a direct message");

	const pending = handlers.waitHeld({ agent: "alice", after: seen.cursor, timeoutMs: 1000 });
	assert.equal(waiters.count(), 1);

	advance(1000);
	fireTimers();
	const result = await pending;

	assert.deepEqual(result, { timedOut: true, mailboxTail: [], cursor: seen.cursor });
	assert.equal(waiters.count(), 0);
});

test("two waiters on one agent resolve independently", async t => {
	const { handlers, waiters } = setup(t);
	const fromBob = handlers.waitHeld({ agent: "alice", from: "bob", timeoutMs: 60_000 });
	const fromCarol = handlers.waitHeld({ agent: "alice", from: "carol", timeoutMs: 60_000 });
	assert.equal(waiters.count(), 2);

	await handlers.send({ from: "bob", target: { kind: "agent", id: "alice" }, text: "bob reply" });
	const bobResult = await fromBob;
	assert.equal(bobResult.timedOut, false);
	if (bobResult.timedOut) throw new Error("Expected a direct message");
	assert.equal(bobResult.message.body, "bob reply");
	assert.equal(waiters.count(), 1);

	await handlers.send({ from: "carol", target: { kind: "agent", id: "alice" }, text: "carol reply" });
	const carolResult = await fromCarol;
	assert.equal(carolResult.timedOut, false);
	if (carolResult.timedOut) throw new Error("Expected a direct message");
	assert.equal(carolResult.message.body, "carol reply");
	assert.equal(waiters.count(), 0);
});
