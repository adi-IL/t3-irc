import { MailboxStore } from "./mailbox.ts";
import { Registry } from "./registry.ts";
import { WaiterRegistry } from "./waiters.ts";

export interface SettledMilestone {
	type: "thread.run_settled";
	threadId: string;
	runId?: string;
}

export interface SettleDeps {
	registry: Registry;
	store: MailboxStore;
	waiters: WaiterRegistry;
}

/** Parse a T3 MCP Events milestone. Only thread.run_settled with a threadId is accepted. */
export function parseMilestoneEvent(raw: unknown): SettledMilestone | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
	const event = raw as Record<string, unknown>;
	if (event.type !== "thread.run_settled") return null;
	if (typeof event.threadId !== "string" || event.threadId.length === 0) return null;
	const milestone: SettledMilestone = { type: "thread.run_settled", threadId: event.threadId };
	if (typeof event.runId === "string" && event.runId.length > 0) milestone.runId = event.runId;
	return milestone;
}

/**
 * One tick for a webhook or polling fallback. A settled event wakes the waiter;
 * the broker mailbox decides the reply text and cursor.
 */
export function notifySettled(threadId: string, deps: SettleDeps): number {
	const agent = deps.registry.list().find(entry => entry.threadId === threadId);
	if (!agent) return 0;
	return deps.waiters.resolveMailbox(agent.id, deps.store.getMailbox(agent.id, { directOnly: true }));
}
