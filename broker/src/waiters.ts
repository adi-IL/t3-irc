import { isDirectMessage, type IrcMessage } from "./mailbox.ts";

export type WaitResult =
	| { timedOut: false; message: IrcMessage; cursor: string }
	| { timedOut: true; mailboxTail: IrcMessage[]; cursor: string | null };

export interface WaitRequest {
	agent: string;
	from?: string;
	after?: string | null;
	cursor: string | null;
	timeoutMs: number;
	resolve: (result: WaitResult) => void;
}

interface HeldWait extends WaitRequest {
	id: number;
	createdAt: number;
}

/** Pure registry of pending irc_wait calls. Timers and IO stay with the caller. */
export class WaiterRegistry {
	readonly #waiters = new Map<number, HeldWait>();
	readonly #now: () => number;
	#nextId = 1;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	register(request: WaitRequest): () => void {
		const id = this.#nextId++;
		this.#waiters.set(id, { ...request, id, createdAt: this.#now() });
		return () => {
			this.#waiters.delete(id);
		};
	}

	resolveForAgent(agent: string, message: IrcMessage): boolean {
		return this.resolveMailbox(agent, [message]) > 0;
	}

	resolveMailbox(agent: string, messages: IrcMessage[]): number {
		let resolved = 0;
		for (const [id, waiter] of [...this.#waiters]) {
			if (waiter.agent !== agent || !this.#waiters.has(id)) continue;
			const start = waiter.after ? messages.findIndex(message => message.id === waiter.after) + 1 : 0;
			const candidate = messages
				.slice(start)
				.find(message => isDirectMessage(message) && (!waiter.from || message.from === waiter.from));
			if (!candidate) continue;
			this.#waiters.delete(id);
			waiter.resolve({ timedOut: false, message: candidate, cursor: candidate.id });
			resolved++;
		}
		return resolved;
	}

	timeoutExpired(now: number = this.#now()): number {
		let expired = 0;
		for (const [id, waiter] of [...this.#waiters]) {
			if (now - waiter.createdAt < waiter.timeoutMs) continue;
			this.#waiters.delete(id);
			waiter.resolve({ timedOut: true, mailboxTail: [], cursor: waiter.cursor });
			expired++;
		}
		return expired;
	}

	count(): number {
		return this.#waiters.size;
	}

	waitingAgents(): string[] {
		return [...new Set([...this.#waiters.values()].map(waiter => waiter.agent))];
	}
}
