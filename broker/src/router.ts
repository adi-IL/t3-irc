import { MailboxStore, type IrcReceipt } from "./mailbox.ts";
import { Registry, type AgentRegistration } from "./registry.ts";
import type { WaiterRegistry } from "./waiters.ts";

export type DeliveryMode = "steer" | "queue";

export interface T3DeliveryClient {
	sendToThread(threadId: string, body: string, mode?: DeliveryMode): Promise<void>;
}

export type SendTarget =
	| { kind: "agent"; id: string }
	| { kind: "room"; name: string };

export interface SendInput {
	from: string;
	target: SendTarget;
	text: string;
	broadcast?: boolean;
	wakeRelay?: boolean;
	progress?: boolean;
	delivery?: DeliveryMode;
}

export interface RouterDeps {
	store: MailboxStore;
	registry: Registry;
	t3: T3DeliveryClient;
	now?: () => number;
	waiters?: WaiterRegistry;
}

const WAKE_LIMIT = 20;
const WAKE_WINDOW_MS = 10 * 60_000;

class WakeBudget {
	readonly #wakes = new Map<string, number[]>();
	readonly #now: () => number;

	constructor(now: () => number) {
		this.#now = now;
	}

	spend(from: string, to: string): boolean {
		const key = `${from}\0${to}`;
		const cutoff = this.#now() - WAKE_WINDOW_MS;
		const recent = (this.#wakes.get(key) ?? []).filter(at => at > cutoff);
		if (recent.length >= WAKE_LIMIT) {
			this.#wakes.set(key, recent);
			return false;
		}
		recent.push(this.#now());
		this.#wakes.set(key, recent);
		return true;
	}
}

export class Router {
	readonly #store: MailboxStore;
	readonly #registry: Registry;
	readonly #t3: T3DeliveryClient;
	readonly #now: () => number;
	readonly #budget: WakeBudget;
	readonly #waiters?: WaiterRegistry;

	constructor(deps: RouterDeps) {
		this.#store = deps.store;
		this.#registry = deps.registry;
		this.#t3 = deps.t3;
		this.#now = deps.now ?? Date.now;
		this.#budget = new WakeBudget(this.#now);
		this.#waiters = deps.waiters;
	}

	async send(input: SendInput): Promise<IrcReceipt[]> {
		const sender = this.#registry.lookup(input.from);
		if (!sender?.joined) {
			const recipients = this.#resolveRecipients(input);
			if (recipients.length === 0) {
				return [{ to: input.from, state: "failed", error: `Unknown sender "${input.from}".` }];
			}
			return recipients.map(recipient => ({
				to: recipient.id,
				state: "failed",
				error: `Unknown sender "${input.from}".`,
			}));
		}

		if (!input.broadcast && input.target.kind === "agent") {
			const target = this.#registry.lookup(input.target.id);
			if (!target?.joined) {
				return [{
					to: input.target.id,
					state: "failed",
					error: `Unknown or unjoined agent "${input.target.id}".`,
				}];
			}
		}

		const recipients = this.#resolveRecipients(input);
		if (input.broadcast && !sender.coordinator) {
			return recipients.map(recipient => ({
				to: recipient.id,
				state: "failed",
				error: `Only coordinators can broadcast; "${input.from}" is not a coordinator.`,
			}));
		}

		// An empty room or a broadcast with zero other joined agents returns no receipts.
		const receipts: IrcReceipt[] = [];
		for (const recipient of recipients) {
			receipts.push(await this.#deliver(input, recipient));
		}
		return receipts;
	}

	#resolveRecipients(input: SendInput): AgentRegistration[] {
		if (input.broadcast) {
			return this.#registry.listJoined().filter(agent => agent.id !== input.from);
		}
		if (input.target.kind === "room") {
			return this.#registry.lookupRoom(input.target.name).filter(agent => agent.id !== input.from);
		}
		const agent = this.#registry.lookup(input.target.id);
		return agent?.joined ? [agent] : [];
	}

	async #deliver(input: SendInput, recipient: AgentRegistration): Promise<IrcReceipt> {
		const shouldWake = !input.wakeRelay && !input.progress;
		if (shouldWake && !this.#budget.spend(input.from, recipient.id)) {
			return {
				to: recipient.id,
				state: "failed",
				error: `Wake budget exceeded for "${recipient.id}" (20 wakes per 10 minutes).`,
			};
		}

		const message = this.#store.append({
			from: input.from,
			to: recipient.id,
			body: input.text,
			ts: this.#now(),
			room: input.target.kind === "room" ? input.target.name : undefined,
			broadcast: Boolean(input.broadcast),
			wakeRelay: Boolean(input.wakeRelay),
			progress: Boolean(input.progress),
		});

		if (!input.broadcast && shouldWake) {
			this.#waiters?.resolveForAgent(recipient.id, message);
		}

		if (!shouldWake) {
			return { to: recipient.id, state: "queued" };
		}

		try {
			await this.#t3.sendToThread(recipient.threadId, `${input.from}: ${input.text}`, input.delivery ?? "steer");
			this.#store.recordReceipt(message.id, recipient.id, "injected", this.#now());
			return { to: recipient.id, state: "injected" };
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			this.#store.recordReceipt(message.id, recipient.id, "failed", this.#now(), reason);
			return { to: recipient.id, state: "failed", error: reason };
		}
	}
}
