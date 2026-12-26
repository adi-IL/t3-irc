import { isDirectMessage, MailboxStore, type IrcMessage, type IrcReceipt } from "./mailbox.ts";
import { Registry, type AgentRegistration } from "./registry.ts";
import { Router, type SendInput } from "./router.ts";
import { WaiterRegistry, type WaitResult } from "./waiters.ts";

export type { WaitResult } from "./waiters.ts";

export const DEFAULT_WAIT_TIMEOUT_MS = 120_000;

export interface T3Verifier {
	verify(threadId: string): Promise<boolean>;
}

export interface BrokerServices {
	store: MailboxStore;
	registry: Registry;
	router: Router;
	t3: T3Verifier;
	waiters: WaiterRegistry;
	scheduleTimer?: (fn: () => void, ms: number) => () => void;
}

export type JoinResult =
	| { ok: true; registration: AgentRegistration }
	| { ok: false; error: string };

export interface WaitInput {
	agent: string;
	after?: string | null;
	from?: string;
	timeoutMs?: number;
}

export type HistoryInput =
	| { kind: "agent"; agent: string; limit?: number; directOnly?: boolean }
	| { kind: "pair"; first: string; second: string; limit?: number; directOnly?: boolean };

export type JoinInput = Omit<AgentRegistration, "joined">;

export interface BrokerHandlers {
	join(input: JoinInput): Promise<JoinResult>;
	send(input: SendInput): Promise<IrcReceipt[]>;
	wait(input: WaitInput): WaitResult;
	waitHeld(input: WaitInput): Promise<WaitResult>;
	roster(input?: { room?: string }): AgentRegistration[];
	history(input: HistoryInput): IrcMessage[];
}

export function createHandlers(services: BrokerServices): BrokerHandlers {
	const { store, registry, router, t3, waiters } = services;
	const scheduleTimer = services.scheduleTimer ?? ((fn, ms) => {
		const timer = setTimeout(fn, ms);
		return () => clearTimeout(timer);
	});

	const readWait = (input: WaitInput): WaitResult => {
		const direct = store.getMailbox(input.agent, { directOnly: true });
		const start = input.after ? direct.findIndex(message => message.id === input.after) + 1 : 0;
		const pending = direct.slice(start);
		const candidates = input.from ? pending.filter(message => message.from === input.from) : pending;

		if (candidates.length > 0) {
			return { timedOut: false, message: candidates[0], cursor: candidates[0].id };
		}
		return {
			timedOut: true,
			mailboxTail: candidates,
			cursor: candidates.at(-1)?.id ?? input.after ?? null,
		};
	};

	return {
		async join(input) {
			const confirmed = await t3.verify(input.threadId);
			if (!confirmed) return { ok: false, error: `T3 could not confirm thread "${input.threadId}".` };
			return { ok: true, registration: registry.register({ ...input, joined: true }) };
		},

		send(input) {
			return router.send(input);
		},

		wait(input) {
			return readWait(input);
		},

		waitHeld(input) {
			const immediate = readWait(input);
			if (!immediate.timedOut) return Promise.resolve(immediate);
			const timeoutMs = input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
			const cursor = immediate.cursor;
			return new Promise<WaitResult>(resolve => {
				let cancelTimer = () => {};
				const remove = waiters.register({
					agent: input.agent,
					from: input.from,
					after: input.after,
					cursor,
					timeoutMs,
					resolve: result => {
						cancelTimer();
						resolve(result);
					},
				});
				cancelTimer = scheduleTimer(() => {
					remove();
					waiters.timeoutExpired();
					resolve({ timedOut: true, mailboxTail: [], cursor });
				}, timeoutMs);
			});
		},

		roster(input) {
			return input?.room ? registry.lookupRoom(input.room) : registry.listJoined();
		},

		history(input) {
			const messages =
				input.kind === "agent"
					? store.getHistoryByAgent(input.agent, input.limit)
					: store.getHistoryByPair(input.first, input.second, input.limit);
			return input.directOnly ? messages.filter(isDirectMessage) : messages;
		},
	};
}
