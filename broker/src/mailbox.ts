import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const MAILBOX_CAP = 100;

export type ReceiptState = "queued" | "injected" | "failed";

export interface IrcMessage {
	id: string;
	from: string;
	to: string;
	body: string;
	ts: number;
	replyTo?: string;
	room?: string;
	broadcast: boolean;
	wakeRelay: boolean;
	progress: boolean;
}

export interface IrcReceipt {
	to: string;
	state: ReceiptState;
	error?: string;
}

export interface ReceiptEvent {
	messageId: string;
	to: string;
	state: ReceiptState;
	error?: string;
	ts: number;
}

/** A message that settles a wait. Progress notes and broadcasts do not. */
export function isDirectMessage(message: IrcMessage): boolean {
	return !message.progress && !message.broadcast;
}

interface MessageRow {
	id: string;
	from_agent: string;
	to_agent: string;
	body: string;
	ts: number;
	reply_to: string | null;
	room: string | null;
	broadcast: number;
	wake_relay: number;
	progress: number;
}

interface ReceiptRow {
	message_id: string;
	to_agent: string;
	state: string;
	error: string | null;
	ts: number;
}

function parseMessage(row: MessageRow): IrcMessage {
	const message: IrcMessage = {
		id: row.id,
		from: row.from_agent,
		to: row.to_agent,
		body: row.body,
		ts: row.ts,
		broadcast: row.broadcast === 1,
		wakeRelay: row.wake_relay === 1,
		progress: row.progress === 1,
	};
	if (row.reply_to !== null) message.replyTo = row.reply_to;
	if (row.room !== null) message.room = row.room;
	return message;
}

function parseReceipt(row: ReceiptRow): ReceiptEvent {
	if (row.state !== "queued" && row.state !== "injected" && row.state !== "failed") {
		throw new Error(`Unknown receipt state in store: ${row.state}`);
	}
	const event: ReceiptEvent = {
		messageId: row.message_id,
		to: row.to_agent,
		state: row.state,
		ts: row.ts,
	};
	if (row.error !== null) event.error = row.error;
	return event;
}

export class MailboxStore {
	readonly #db: DatabaseSync;

	constructor(path: string) {
		this.#db = new DatabaseSync(path);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS messages (
				seq INTEGER PRIMARY KEY AUTOINCREMENT,
				id TEXT NOT NULL UNIQUE,
				from_agent TEXT NOT NULL,
				to_agent TEXT NOT NULL,
				body TEXT NOT NULL,
				ts INTEGER NOT NULL,
				reply_to TEXT,
				room TEXT,
				broadcast INTEGER NOT NULL DEFAULT 0,
				wake_relay INTEGER NOT NULL DEFAULT 0,
				progress INTEGER NOT NULL DEFAULT 0
			);
			CREATE TABLE IF NOT EXISTS mailbox_entries (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				agent_id TEXT NOT NULL,
				message_id TEXT NOT NULL REFERENCES messages(id)
			);
			CREATE INDEX IF NOT EXISTS mailbox_entries_agent ON mailbox_entries(agent_id, id);
			CREATE TABLE IF NOT EXISTS receipts (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				message_id TEXT NOT NULL,
				to_agent TEXT NOT NULL,
				state TEXT NOT NULL,
				error TEXT,
				ts INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS receipts_message ON receipts(message_id, id);
		`);
	}

	close(): void {
		this.#db.close();
	}

	/** Write one message to full history and the recipient's capped mailbox, with a queued receipt. */
	append(input: Omit<IrcMessage, "id">): IrcMessage {
		const message: IrcMessage = { ...input, id: randomUUID() };
		this.#db.exec("BEGIN");
		try {
			this.#db
				.prepare(
					`INSERT INTO messages
					(id, from_agent, to_agent, body, ts, reply_to, room, broadcast, wake_relay, progress)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					message.id,
					message.from,
					message.to,
					message.body,
					message.ts,
					message.replyTo ?? null,
					message.room ?? null,
					Number(message.broadcast),
					Number(message.wakeRelay),
					Number(message.progress),
				);
			this.#db
				.prepare("INSERT INTO mailbox_entries (agent_id, message_id) VALUES (?, ?)")
				.run(message.to, message.id);
			this.#db
				.prepare(
					"DELETE FROM mailbox_entries WHERE agent_id = ? AND id NOT IN (SELECT id FROM mailbox_entries WHERE agent_id = ? ORDER BY id DESC LIMIT ?)",
				)
				.run(message.to, message.to, MAILBOX_CAP);
			this.#db
				.prepare("INSERT INTO receipts (message_id, to_agent, state, ts) VALUES (?, ?, 'queued', ?)")
				.run(message.id, message.to, message.ts);
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
		return message;
	}

	recordReceipt(messageId: string, to: string, state: Exclude<ReceiptState, "queued">, ts: number, error?: string): void {
		this.#db
			.prepare("INSERT INTO receipts (message_id, to_agent, state, error, ts) VALUES (?, ?, ?, ?, ?)")
			.run(messageId, to, state, error ?? null, ts);
	}

	getReceiptHistory(messageId: string): ReceiptEvent[] {
		const rows = this.#db
			.prepare("SELECT message_id, to_agent, state, error, ts FROM receipts WHERE message_id = ? ORDER BY id")
			.all(messageId) as unknown as ReceiptRow[];
		return rows.map(parseReceipt);
	}

	getMailbox(agentId: string, options?: { directOnly?: boolean }): IrcMessage[] {
		const rows = this.#db
			.prepare(
				`SELECT m.id, m.from_agent, m.to_agent, m.body, m.ts, m.reply_to, m.room,
					m.broadcast, m.wake_relay, m.progress
				FROM mailbox_entries e JOIN messages m ON m.id = e.message_id
				WHERE e.agent_id = ? ORDER BY e.id`,
			)
			.all(agentId) as unknown as MessageRow[];
		const messages = rows.map(parseMessage);
		return options?.directOnly ? messages.filter(isDirectMessage) : messages;
	}

	getHistoryByAgent(agentId: string, limit = 100): IrcMessage[] {
		const rows = this.#db
			.prepare(
				`SELECT id, from_agent, to_agent, body, ts, reply_to, room, broadcast, wake_relay, progress
				FROM messages WHERE from_agent = ? OR to_agent = ? ORDER BY seq DESC LIMIT ?`,
			)
			.all(agentId, agentId, limit) as unknown as MessageRow[];
		return rows.reverse().map(parseMessage);
	}

	getHistoryByPair(first: string, second: string, limit = 100): IrcMessage[] {
		const rows = this.#db
			.prepare(
				`SELECT id, from_agent, to_agent, body, ts, reply_to, room, broadcast, wake_relay, progress
				FROM messages
				WHERE (from_agent = ? AND to_agent = ?) OR (from_agent = ? AND to_agent = ?)
				ORDER BY seq DESC LIMIT ?`,
			)
			.all(first, second, second, first, limit) as unknown as MessageRow[];
		return rows.reverse().map(parseMessage);
	}
}
