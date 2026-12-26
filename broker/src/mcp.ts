import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { BrokerHandlers, HistoryInput, JoinInput, WaitInput } from "./handlers.ts";
import type { SendInput } from "./router.ts";

const TOOLS = [
	{
		name: "irc_join",
		description: "Register this thread with the broker.",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string" },
				threadId: { type: "string" },
				provider: { type: "string" },
				projectId: { type: "string" },
				worktreePath: { type: ["string", "null"] },
				coordinator: { type: "boolean" },
				room: { type: "string" },
			},
			required: ["id", "threadId", "provider", "projectId", "worktreePath", "coordinator"],
			additionalProperties: false,
		},
	},
	{
		name: "irc_send",
		description: "Send a message to an agent, a room, or a broadcast. steer is the default delivery mode.",
		inputSchema: {
			type: "object",
			properties: {
				delivery: { type: "string", enum: ["steer", "queue"] },
				from: { type: "string" },
				target: {
					oneOf: [
						{
							type: "object",
							properties: { kind: { const: "agent" }, id: { type: "string" } },
							required: ["kind", "id"],
							additionalProperties: false,
						},
						{
							type: "object",
							properties: { kind: { const: "room" }, name: { type: "string" } },
							required: ["kind", "name"],
							additionalProperties: false,
						},
					],
				},
				text: { type: "string" },
				broadcast: { type: "boolean" },
				wakeRelay: { type: "boolean" },
				progress: { type: "boolean" },
			},
			required: ["from", "target", "text"],
			additionalProperties: false,
		},
	},
	{
		name: "irc_wait",
		description: "Read the next direct message or hold until one arrives or timeout.",
		inputSchema: {
			type: "object",
			properties: {
				agent: { type: "string" },
				after: { type: ["string", "null"] },
				from: { type: "string" },
				timeoutMs: { type: "number" },
			},
			required: ["agent"],
			additionalProperties: false,
		},
	},
	{
		name: "irc_roster",
		description: "List registered agents or the members of one room.",
		inputSchema: {
			type: "object",
			properties: { room: { type: "string" } },
			additionalProperties: false,
		},
	},
	{
		name: "irc_history",
		description: "Read recent messages for one agent or for a pair.",
		inputSchema: {
			type: "object",
			properties: {
				kind: { type: "string", enum: ["agent", "pair"] },
				agent: { type: "string" },
				first: { type: "string" },
				second: { type: "string" },
				limit: { type: "number" },
				directOnly: { type: "boolean" },
			},
			required: ["kind"],
			additionalProperties: false,
		},
	},
];

function asObject(value: unknown, name: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`${name} must be an object`);
	}
	return value as Record<string, unknown>;
}

function requiredString(value: unknown, name: string): string {
	if (typeof value !== "string" || value.length === 0) throw new Error(`${name} must be a non-empty string`);
	return value;
}

function optionalString(value: unknown, name: string): string | undefined {
	if (value === undefined) return undefined;
	return requiredString(value, name);
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "boolean") throw new Error(`${name} must be a boolean`);
	return value;
}

function optionalNumber(value: unknown, name: string): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		throw new Error(`${name} must be a positive number`);
	}
	return value;
}

function parseJoin(args: Record<string, unknown>): JoinInput {
	if (args.joined !== undefined) throw new Error("joined must not be supplied by the caller");
	const worktreePath = args.worktreePath;
	if (worktreePath !== null && typeof worktreePath !== "string") {
		throw new Error("worktreePath must be a string or null");
	}
	if (typeof args.coordinator !== "boolean") throw new Error("coordinator must be a boolean");
	const record: AgentRegistration = {
		id: requiredString(args.id, "id"),
		threadId: requiredString(args.threadId, "threadId"),
		provider: requiredString(args.provider, "provider"),
		projectId: requiredString(args.projectId, "projectId"),
		worktreePath,
		coordinator: args.coordinator,
	};
	const room = optionalString(args.room, "room");
	if (room !== undefined) record.room = room;
	return record;
}

function optionalDelivery(value: unknown, name: string): SendInput["delivery"] {
	if (value === undefined) return undefined;
	if (value !== "steer" && value !== "queue") throw new Error(`${name} must be "steer" or "queue"`);
	return value;
}

function parseSend(args: Record<string, unknown>): SendInput {
	const target = asObject(args.target, "target");
	let parsedTarget: SendInput["target"];
	if (target.kind === "agent") {
		parsedTarget = { kind: "agent", id: requiredString(target.id, "target.id") };
	} else if (target.kind === "room") {
		parsedTarget = { kind: "room", name: requiredString(target.name, "target.name") };
	} else {
		throw new Error("target.kind must be 'agent' or 'room'");
	}
	const input: SendInput = {
		from: requiredString(args.from, "from"),
		target: parsedTarget,
		text: requiredString(args.text, "text"),
	};
	const broadcast = optionalBoolean(args.broadcast, "broadcast");
	const wakeRelay = optionalBoolean(args.wakeRelay, "wakeRelay");
	const progress = optionalBoolean(args.progress, "progress");
	if (broadcast !== undefined) input.broadcast = broadcast;
	if (wakeRelay !== undefined) input.wakeRelay = wakeRelay;
	if (progress !== undefined) input.progress = progress;
	const delivery = optionalDelivery(args.delivery, "delivery");
	if (delivery !== undefined) input.delivery = delivery;
	return input;
}

function parseWait(args: Record<string, unknown>): WaitInput {
	if (args.after !== undefined && args.after !== null && typeof args.after !== "string") {
		throw new Error("after must be a string or null");
	}
	const input: WaitInput = {
		agent: requiredString(args.agent, "agent"),
		after: args.after as string | null | undefined,
	};
	const from = optionalString(args.from, "from");
	const timeoutMs = optionalNumber(args.timeoutMs, "timeoutMs");
	if (from !== undefined) input.from = from;
	if (timeoutMs !== undefined) input.timeoutMs = timeoutMs;
	return input;
}

function parseHistory(args: Record<string, unknown>): HistoryInput {
	const limit = optionalNumber(args.limit, "limit");
	const directOnly = optionalBoolean(args.directOnly, "directOnly");
	if (args.kind === "agent") {
		const input: HistoryInput = { kind: "agent", agent: requiredString(args.agent, "agent") };
		if (limit !== undefined) input.limit = limit;
		if (directOnly !== undefined) input.directOnly = directOnly;
		return input;
	}
	if (args.kind === "pair") {
		const input: HistoryInput = {
			kind: "pair",
			first: requiredString(args.first, "first"),
			second: requiredString(args.second, "second"),
		};
		if (limit !== undefined) input.limit = limit;
		if (directOnly !== undefined) input.directOnly = directOnly;
		return input;
	}
	throw new Error("history kind must be 'agent' or 'pair'");
}

async function dispatch(handlers: BrokerHandlers, name: string, args: unknown): Promise<unknown> {
	const fields = asObject(args, "arguments");
	switch (name) {
		case "irc_join":
			return handlers.join(parseJoin(fields));
		case "irc_send":
			return handlers.send(parseSend(fields));
		case "irc_wait":
			return handlers.waitHeld(parseWait(fields));
		case "irc_roster":
			return handlers.roster({ room: optionalString(fields.room, "room") });
		case "irc_history":
			return handlers.history(parseHistory(fields));
		default:
			throw new Error(`Unknown tool: ${name}`);
	}
}

export function createMcpServer(broker: { handlers: BrokerHandlers }): Server {
	const server = new Server({ name: "t3-irc-broker", version: "0.1.0" }, { capabilities: { tools: {} } });
	server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
	server.setRequestHandler(CallToolRequestSchema, async request => {
		try {
			const result = await dispatch(broker.handlers, request.params.name, request.params.arguments ?? {});
			return { content: [{ type: "text", text: JSON.stringify(result) }] };
		} catch (error) {
			return {
				isError: true,
				content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
			};
		}
	});
	return server;
}
