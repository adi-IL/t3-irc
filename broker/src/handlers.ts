import { isDirectMessage, MailboxStore, type IrcMessage, type IrcReceipt } from "./mailbox.ts";
import { Registry, type AgentRegistration } from "./registry.ts";
import { Router, type SendInput } from "./router.ts";

export interface T3Verifier {
	verify(threadId: string): Promise<boolean>;
}

export interface BrokerServices {
	store: MailboxStore;
	registry: Registry;
	router: Router;
	t3: T3Verifier;
}

export type JoinResult =
	| { ok: true; registration: AgentRegistration }
	| { ok: false; error: string };

export interface WaitInput {
	agent: string;
	after?: string | null;
	from?: string;
}

export type WaitResult =
	| { timedOut: false; message: IrcMessage; cursor: string }
	| { timedOut: true; mailboxTail: IrcMessage[]; cursor: string | null };

export type HistoryInput =
	| { kind: "agent"; agent: string; limit?: number; directOnly?: boolean }
	| { kind: "pair"; first: string; second: string; limit?: number; directOnly?: boolean };

export interface BrokerHandlers {
	join(input: AgentRegistration): Promise<JoinResult>;
	send(input: SendInput): Promise<IrcReceipt[]>;
	wait(input: WaitInput): WaitResult;
	roster(input?: { room?: string }): AgentRegistration[];
	history(input: HistoryInput): IrcMessage[];
}

export function createHandlers(services: BrokerServices): BrokerHandlers {
	const { store, registry, router, t3 } = services;

	return {
		async join(input) {
			const confirmed = await t3.verify(input.threadId);
			if (!confirmed) return { ok: false, error: `T3 could not confirm thread "${input.threadId}".` };
			return { ok: true, registration: registry.register(input) };
		},

		send(input) {
			return router.send(input);
		},

		wait(input) {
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
		},

		roster(input) {
			return input?.room ? registry.lookupRoom(input.room) : registry.list();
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
