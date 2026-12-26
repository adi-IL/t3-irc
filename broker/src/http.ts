import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js";
import type { BrokerConfig } from "./config.ts";
import { createMcpServer } from "./mcp.ts";
import type { BuiltBroker } from "./server.ts";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

interface Session {
	transport: StreamableHTTPServerTransport;
	server: McpServer;
}

export interface BrokerHttpServer {
	server: Server;
	close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { "Content-Type": "application/json" });
	res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
		size += buffer.length;
		if (size > MAX_BODY_BYTES) throw new Error("Request body too large");
		chunks.push(buffer);
	}
	if (size === 0) return undefined;
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Streamable HTTP transport on /mcp. All sessions share the one broker's store and waiters. */
export function createHttpServer(broker: BuiltBroker, config: BrokerConfig): BrokerHttpServer {
	const sessions = new Map<string, Session>();

	const server = createServer((req, res) => {
		void handle(req, res).catch(error => {
			if (!res.headersSent) {
				sendJson(res, 500, {
					jsonrpc: "2.0",
					id: null,
					error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
				});
			} else {
				res.end();
			}
		});
	});

	async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
		if (url.pathname !== "/mcp") {
			sendJson(res, 404, { error: "Not found" });
			return;
		}

		const requestedSession = req.headers["mcp-session-id"];
		const existing = typeof requestedSession === "string" ? sessions.get(requestedSession) : undefined;
		if (requestedSession && !existing) {
			sendJson(res, 404, { error: "Unknown MCP session" });
			return;
		}

		if (req.method === "POST") {
			let body: unknown;
			try {
				body = await readBody(req);
			} catch (error) {
				sendJson(res, 400, { error: error instanceof Error ? error.message : "Invalid JSON body" });
				return;
			}
			let session = existing;
			if (!session) {
				const mcpServer = createMcpServer(broker);
				const transport = new StreamableHTTPServerTransport({
					sessionIdGenerator: () => randomUUID(),
					enableJsonResponse: true,
					allowedHosts: config.allowedHosts,
					onsessioninitialized: id => {
						sessions.set(id, { transport, server: mcpServer });
					},
					onsessionclosed: id => {
						sessions.delete(id);
						void mcpServer.close();
					},
				});
				await mcpServer.connect(transport);
				session = { transport, server: mcpServer };
			}
			await session.transport.handleRequest(req, res, body);
			return;
		}

		if (req.method === "GET" || req.method === "DELETE") {
			if (!existing) {
				sendJson(res, 405, { error: "Method requires an MCP session" });
				return;
			}
			await existing.transport.handleRequest(req, res);
			return;
		}

		sendJson(res, 405, { error: "Method not allowed" });
	}

	return {
		server,
		async close() {
			for (const session of sessions.values()) await session.server.close();
			sessions.clear();
			await new Promise<void>((resolve, reject) => {
				server.close(error => (error ? reject(error) : resolve()));
			});
		},
	};
}
