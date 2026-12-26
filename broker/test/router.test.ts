import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { MailboxStore } from "../src/mailbox.ts";
import { Registry, type AgentRegistration } from "../src/registry.ts";
import { Router, type DeliveryMode, type T3DeliveryClient } from "../src/router.ts";

class FakeT3Client implements T3DeliveryClient {
	readonly calls: { threadId: string; body: string; mode?: DeliveryMode }[] = [];
	failWith: Error | null = null;

	async sendToThread(threadId: string, body: string, mode?: DeliveryMode): Promise<void> {
		this.calls.push({ threadId, body, mode });
		if (this.failWith) throw this.failWith;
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
	let clock = 1_700_000_000_000;
	const router = new Router({ store, registry, t3, now: () => clock });
	return {
		store,
		registry,
		t3,
		router,
		advance: (ms: number) => {
			clock += ms;
		},
	};
}

test("queued then injected records both receipt states and delivers to the T3 thread", async t => {
	const { store, t3, router } = setup(t);

	const receipts = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "hello bob",
	});

	assert.deepEqual(receipts, [{ to: "bob", state: "injected" }]);
	assert.deepEqual(t3.calls, [{ threadId: "thread-bob", body: "alice: hello bob", mode: "steer" }]);
	const mailbox = store.getMailbox("bob");
	assert.equal(mailbox.length, 1);
	assert.equal(mailbox[0].from, "alice");
	assert.equal(mailbox[0].body, "hello bob");
	assert.deepEqual(
		store.getReceiptHistory(mailbox[0].id).map(event => event.state),
		["queued", "injected"],
	);
});

test("T3 failure gives a failed receipt with the error text", async t => {
	const { store, t3, router } = setup(t);
	t3.failWith = new Error("thread-bob is settled");

	const receipts = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "hello bob",
	});

	assert.deepEqual(receipts, [{ to: "bob", state: "failed", error: "thread-bob is settled" }]);
	const mailbox = store.getMailbox("bob");
	assert.equal(mailbox.length, 1);
	assert.deepEqual(
		store.getReceiptHistory(mailbox[0].id).map(event => ({ state: event.state, error: event.error })),
		[
			{ state: "queued", error: undefined },
			{ state: "failed", error: "thread-bob is settled" },
		],
	);
});

test("100 message cap drops the oldest mailbox entries while history keeps all messages", async t => {
	const { store, t3, router } = setup(t);

	for (let i = 0; i < 105; i++) {
		await router.send({
			from: "alice",
			target: { kind: "agent", id: "bob" },
			text: `msg ${i}`,
			wakeRelay: true,
		});
	}

	const mailbox = store.getMailbox("bob");
	assert.equal(mailbox.length, 100);
	assert.equal(mailbox[0].body, "msg 5");
	assert.equal(mailbox[99].body, "msg 104");
	assert.equal(t3.calls.length, 0);

	const pairHistory = store.getHistoryByPair("alice", "bob", 200);
	assert.equal(pairHistory.length, 105);
	assert.equal(pairHistory[0].body, "msg 0");
	assert.equal(store.getHistoryByAgent("bob", 200).length, 105);
	assert.equal(store.getHistoryByAgent("carol", 200).length, 0);
});

test("broadcast from a non coordinator is refused for every recipient", async t => {
	const { store, t3, router } = setup(t);

	const receipts = await router.send({
		from: "bob",
		target: { kind: "agent", id: "carol" },
		text: "everyone",
		broadcast: true,
	});

	assert.equal(receipts.length, 3);
	for (const receipt of receipts) {
		assert.equal(receipt.state, "failed");
		assert.match(receipt.error ?? "", /coordinator/);
	}
	assert.equal(t3.calls.length, 0);
	assert.equal(store.getMailbox("alice").length, 0);
	assert.equal(store.getMailbox("carol").length, 0);
	assert.equal(store.getMailbox("dave").length, 0);
});

test("broadcast from a coordinator reaches every other registered agent", async t => {
	const { store, t3, router } = setup(t);

	const receipts = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "standup",
		broadcast: true,
	});

	assert.deepEqual(
		receipts.map(receipt => [receipt.to, receipt.state]),
		[["bob", "injected"], ["carol", "injected"], ["dave", "injected"]],
	);
	assert.equal(t3.calls.length, 3);
	assert.equal(store.getMailbox("alice").length, 0);
	assert.equal(store.getMailbox("bob")[0].broadcast, true);
});

test("wake budget refuses the 21st wake within 10 minutes and recovers after the window", async t => {
	const { t3, router, advance } = setup(t);

	for (let i = 0; i < 20; i++) {
		const receipts = await router.send({
			from: "alice",
			target: { kind: "agent", id: "bob" },
			text: `wake ${i}`,
		});
		assert.equal(receipts[0].state, "injected");
	}

	const refused = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "wake 20",
	});
	assert.equal(refused[0].state, "failed");
	assert.match(refused[0].error ?? "", /Wake budget exceeded/);
	assert.equal(t3.calls.length, 20);

	advance(10 * 60_000 + 1);
	const allowed = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "wake 21",
	});
	assert.equal(allowed[0].state, "injected");
	assert.equal(t3.calls.length, 21);
});

test("room resolves to its registered members only", async t => {
	const { store, t3, router } = setup(t);

	const receipts = await router.send({
		from: "alice",
		target: { kind: "room", name: "ops" },
		text: "room note",
	});

	assert.deepEqual(
		receipts.map(receipt => [receipt.to, receipt.state]),
		[["bob", "injected"], ["carol", "injected"]],
	);
	assert.equal(t3.calls.length, 2);
	assert.equal(store.getMailbox("bob")[0].room, "ops");
	assert.equal(store.getMailbox("carol")[0].room, "ops");
	assert.equal(store.getMailbox("dave").length, 0);
});

test("wakeRelay queues without waking the recipient", async t => {
	const { store, t3, router } = setup(t);

	const receipts = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "woken stop output",
		wakeRelay: true,
	});

	assert.deepEqual(receipts, [{ to: "bob", state: "queued" }]);
	assert.equal(t3.calls.length, 0);
	assert.equal(store.getMailbox("bob")[0].wakeRelay, true);
});

test("progress messages do not settle a wait", async t => {
	const { store, t3, router } = setup(t);

	const receipts = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "working on it",
		progress: true,
	});

	assert.deepEqual(receipts, [{ to: "bob", state: "queued" }]);
	assert.equal(t3.calls.length, 0);
	assert.equal(store.getMailbox("bob").length, 1);
	assert.deepEqual(store.getMailbox("bob", { directOnly: true }), []);
});

test("default delivery mode is steer and explicit queue is passed through", async t => {
	const { t3, router } = setup(t);

	await router.send({ from: "alice", target: { kind: "agent", id: "bob" }, text: "first" });
	await router.send({ from: "alice", target: { kind: "agent", id: "bob" }, text: "second", delivery: "queue" });

	assert.deepEqual(t3.calls.map(call => [call.body, call.mode]), [
		["alice: first", "steer"],
		["alice: second", "queue"],
	]);
});

test("progress and wakeRelay reach no client in either delivery mode", async t => {
	const { t3, router } = setup(t);

	for (const delivery of ["steer", "queue"] as const) {
		for (const flag of ["progress", "wakeRelay"] as const) {
			const receipts = await router.send({
				from: "alice",
				target: { kind: "agent", id: "bob" },
				text: `${flag} ${delivery}`,
				delivery,
				[flag]: true,
			});
			assert.deepEqual(receipts, [{ to: "bob", state: "queued" }]);
		}
	}
	assert.equal(t3.calls.length, 0);
});

test("coordinator broadcast and room sends reach joined agents only", async t => {
	const { store, registry, t3, router } = setup(t);
	registry.register(agent("seed", { room: "ops", joined: false }));

	const broadcast = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "all joined",
		broadcast: true,
	});
	assert.deepEqual(
		broadcast.map(receipt => [receipt.to, receipt.state]),
		[["bob", "injected"], ["carol", "injected"], ["dave", "injected"]],
	);

	const room = await router.send({
		from: "alice",
		target: { kind: "room", name: "ops" },
		text: "room joined",
	});
	assert.deepEqual(
		room.map(receipt => [receipt.to, receipt.state]),
		[["bob", "injected"], ["carol", "injected"]],
	);
	assert.equal(store.getMailbox("seed").length, 0);
	assert.equal(t3.calls.some(call => call.body.includes("seed")), false);
});

test("direct to unknown or seeded unjoined agent returns one named failed receipt", async t => {
	const { store, registry, t3, router } = setup(t);
	registry.register(agent("seed", { joined: false }));

	for (const targetId of ["no-such-agent", "seed"]) {
		const receipts = await router.send({
			from: "alice",
			target: { kind: "agent", id: targetId },
			text: "hello",
		});
		assert.deepEqual(receipts, [{
			to: targetId,
			state: "failed",
			error: `Unknown or unjoined agent "${targetId}".`,
		}]);
	}
	assert.equal(store.getHistoryByAgent("alice").length, 0);
	assert.equal(store.getMailbox("seed").length, 0);
	assert.equal(t3.calls.length, 0);
});

test("progress and wakeRelay to an unjoined direct target fail by name", async t => {
	const { registry, t3, router } = setup(t);
	registry.register(agent("seed", { joined: false }));

	for (const flag of ["progress", "wakeRelay"] as const) {
		const receipts = await router.send({
			from: "alice",
			target: { kind: "agent", id: "seed" },
			text: "local note",
			[flag]: true,
		});
		assert.deepEqual(receipts, [{
			to: "seed",
			state: "failed",
			error: 'Unknown or unjoined agent "seed".',
		}]);
	}
	assert.equal(t3.calls.length, 0);
});

test("unjoined sender fails as unknown sender", async t => {
	const { registry, t3, router } = setup(t);
	registry.register(agent("seed", { joined: false }));

	const direct = await router.send({
		from: "seed",
		target: { kind: "agent", id: "bob" },
		text: "hello",
	});
	assert.deepEqual(direct, [{ to: "bob", state: "failed", error: 'Unknown sender "seed".' }]);

	const none = await router.send({
		from: "seed",
		target: { kind: "room", name: "empty-room" },
		text: "hello",
	});
	assert.deepEqual(none, [{ to: "seed", state: "failed", error: 'Unknown sender "seed".' }]);
	assert.equal(t3.calls.length, 0);
});

test("joined direct steer and queue sends still pass", async t => {
	const { t3, router } = setup(t);

	const steer = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "steer note",
		delivery: "steer",
	});
	const queue = await router.send({
		from: "alice",
		target: { kind: "agent", id: "bob" },
		text: "queue note",
		delivery: "queue",
	});

	assert.deepEqual(steer, [{ to: "bob", state: "injected" }]);
	assert.deepEqual(queue, [{ to: "bob", state: "injected" }]);
	assert.deepEqual(t3.calls.map(call => call.mode), ["steer", "queue"]);
});
