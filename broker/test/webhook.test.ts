import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createHandlers } from "../src/handlers.ts";
import { MailboxStore } from "../src/mailbox.ts";
import { Registry, type AgentRegistration } from "../src/registry.ts";
import { Router, type T3DeliveryClient } from "../src/router.ts";
import { T3Client } from "../src/t3client.ts";
import { notifySettled, parseMilestoneEvent } from "../src/webhook.ts";
import { WaiterRegistry } from "../src/waiters.ts";

const MCP_URL = "https://t3.example.invalid/mcp";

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

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json", "mcp-session-id": "session-123" },
	});
}

function toolResult(payload: unknown): Response {
	return jsonResponse({
		jsonrpc: "2.0",
		id: 2,
		result: { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload },
	});
}

function fakeFetchForPoll(next: () => Response): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const body = JSON.parse(init?.body as string) as { method?: string };
		if (body.method === "initialize") {
			return jsonResponse({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } });
		}
		return next();
	}) as typeof fetch;
}

function pollClient(t: TestContext, next: () => Response): T3Client {
	const dir = mkdtempSync(join(tmpdir(), "t3-irc-poll-"));
	const tokenPath = join(dir, "token");
	writeFileSync(tokenPath, "oauth-token\n");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return new T3Client({
		env: { T3_MCP_URL: MCP_URL, T3_TOKEN_FILE: tokenPath },
		fetchImpl: fakeFetchForPoll(next),
	});
}

test("parseMilestoneEvent accepts thread.run_settled with a threadId", () => {
	const event = parseMilestoneEvent({ type: "thread.run_settled", threadId: "thread-alice", runId: "run-1" });
	assert.deepEqual(event, { type: "thread.run_settled", threadId: "thread-alice", runId: "run-1" });
	const withoutRun = parseMilestoneEvent({ type: "thread.run_settled", threadId: "thread-alice" });
	assert.deepEqual(withoutRun, { type: "thread.run_settled", threadId: "thread-alice" });
});

test("parseMilestoneEvent rejects unknown types, missing threadId, and non-object bodies", () => {
	assert.equal(parseMilestoneEvent({ type: "thread.needs_input", threadId: "thread-alice" }), null);
	assert.equal(parseMilestoneEvent({ type: "thread.run_settled" }), null);
	assert.equal(parseMilestoneEvent({ type: "thread.run_settled", threadId: "" }), null);
	assert.equal(parseMilestoneEvent(null), null);
	assert.equal(parseMilestoneEvent("thread.run_settled"), null);
	assert.equal(parseMilestoneEvent(["thread.run_settled", "thread-alice"]), null);
	assert.equal(parseMilestoneEvent(42), null);
});

test("notifySettled resolves a held wait from the mailbox", async t => {
	const store = new MailboxStore(":memory:");
	t.after(() => store.close());
	const registry = new Registry();
	registry.register(agent("alice"));
	registry.register(agent("bob"));
	const waiters = new WaiterRegistry();
	const t3: T3DeliveryClient & { verify(threadId: string): Promise<boolean> } = {
		async sendToThread() {},
		async verify() {
			return true;
		},
	};
	const router = new Router({ store, registry, t3, waiters });
	const handlers = createHandlers({
		store,
		registry,
		router,
		t3,
		waiters,
		scheduleTimer: () => () => {},
	});

	const pending = handlers.waitHeld({ agent: "alice", timeoutMs: 60_000 });
	assert.equal(waiters.count(), 1);

	store.append({
		from: "bob",
		to: "alice",
		body: "reply from mailbox",
		ts: Date.now(),
		broadcast: false,
		wakeRelay: false,
		progress: false,
	});

	const event = parseMilestoneEvent({ type: "thread.run_settled", threadId: "thread-alice", runId: "run-1" });
	assert.ok(event);
	assert.equal(notifySettled("thread-unknown", { registry, store, waiters }), 0);
	assert.equal(notifySettled(event.threadId, { registry, store, waiters }), 1);

	const result = await pending;
	assert.equal(result.timedOut, false);
	if (result.timedOut) throw new Error("Expected a direct message");
	assert.equal(result.message.body, "reply from mailbox");
	assert.equal(waiters.count(), 0);
});

test("pollRunSettled checks t3_thread_read status and latestRunId", async t => {
	const client = pollClient(t, () => toolResult({
		thread: { threadId: "thread-alice", status: "completed", latestRunId: "run-1" },
	}));
	assert.equal(await client.pollRunSettled("thread-alice", "run-1"), true);
	assert.equal(await client.pollRunSettled("thread-alice", "run-2"), false);

	const running = pollClient(t, () => toolResult({
		thread: { threadId: "thread-alice", status: "running", latestRunId: "run-1" },
	}));
	assert.equal(await running.pollRunSettled("thread-alice", "run-1"), false);

	const other = pollClient(t, () => toolResult({
		thread: { threadId: "other-thread", status: "completed", latestRunId: "run-1" },
	}));
	assert.equal(await other.pollRunSettled("thread-alice", "run-1"), false);
});
