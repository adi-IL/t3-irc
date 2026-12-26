import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { AgentRegistration, Registry } from "./registry.ts";
import type { DeliveryMode, T3DeliveryClient } from "./router.ts";

const execFileAsync = promisify(execFile);

export const T3_TIMEOUT_MS = 30_000;

/** Terminal T3 run statuses from OrchestrationV2RunStatus in pingdotgg/t3code. */
export const SETTLED_STATUSES = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);

export interface CliRunner {
	(command: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }>;
}

export interface T3ClientOptions {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	cliRunner?: CliRunner;
	timeoutMs?: number;
}

export interface T3ThreadSummary {
	threadId: string;
	projectId: string | null;
	status: string | null;
	worktreePath: string | null;
	title: string | null;
}

interface JsonRpcResponse {
	error?: { code: number; message: string };
	result?: Record<string, unknown>;
}

interface ToolResult {
	content?: { type: string; text?: string }[];
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
}

function defaultCliRunner(command: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
	return execFileAsync(command, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 });
}

function parseMcpBody(text: string): JsonRpcResponse {
	const trimmed = text.trim();
	const payload = trimmed.startsWith("event:") || trimmed.startsWith("data:")
		? trimmed
			.split(/\r?\n/)
			.filter(line => line.startsWith("data:"))
			.map(line => line.slice(5).trim())
			.filter(Boolean)
			.at(-1)
		: trimmed;
	if (!payload) throw new Error("T3 returned an empty MCP response");
	let parsed: unknown;
	try {
		parsed = JSON.parse(payload);
	} catch {
		throw new Error("T3 returned invalid JSON");
	}
	if (typeof parsed !== "object" || parsed === null) throw new Error("T3 returned a non-object MCP response");
	return parsed as JsonRpcResponse;
}

function textOf(result: ToolResult): string {
	const parts = result.content?.filter(item => item.type === "text" && typeof item.text === "string") ?? [];
	return parts.map(item => item.text).join(" ").trim().slice(0, 500);
}

function extractToolPayload(result: ToolResult): Record<string, unknown> {
	if (result.structuredContent && typeof result.structuredContent === "object") return result.structuredContent;
	const text = textOf(result);
	if (!text) return {};
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, unknown>;
	} catch {
		return { text };
	}
	return {};
}

function nullableText(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function parseThreads(raw: unknown): T3ThreadSummary[] {
	const rows = Array.isArray(raw)
		? raw
		: typeof raw === "object" && raw !== null && Array.isArray((raw as { threads?: unknown }).threads)
			? (raw as { threads: unknown[] }).threads
			: [];
	const summaries: T3ThreadSummary[] = [];
	for (const row of rows) {
		if (typeof row !== "object" || row === null) continue;
		const entry = row as Record<string, unknown>;
		if (typeof entry.threadId !== "string" || entry.threadId.length === 0) continue;
		summaries.push({
			threadId: entry.threadId,
			projectId: nullableText(entry.projectId),
			status: nullableText(entry.status),
			worktreePath: nullableText(entry.worktreePath),
			title: nullableText(entry.title),
		});
	}
	return summaries;
}

export class T3Client implements T3DeliveryClient {
	readonly #url: string;
	readonly #tokenFile: string;
	readonly #cliFallback: boolean;
	readonly #fetchImpl: typeof fetch;
	readonly #cliRunner: CliRunner;
	readonly #timeoutMs: number;
	#requestId = 0;
	#sessionId: string | null = null;
	#sessionPromise: Promise<void> | null = null;

	constructor(options: T3ClientOptions = {}) {
		const env = options.env ?? process.env;
		const cliFallback = env.T3_CLI_FALLBACK === "1";
		const missing = cliFallback ? [] : ["T3_MCP_URL", "T3_TOKEN_FILE"].filter(name => !env[name]);
		if (missing.length > 0) throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
		this.#cliFallback = cliFallback;
		this.#url = env.T3_MCP_URL ?? "";
		this.#tokenFile = env.T3_TOKEN_FILE ?? "";
		this.#fetchImpl = options.fetchImpl ?? fetch;
		this.#cliRunner = options.cliRunner ?? defaultCliRunner;
		this.#timeoutMs = options.timeoutMs ?? T3_TIMEOUT_MS;
	}

	async sendToThread(threadId: string, body: string, mode: DeliveryMode = "steer"): Promise<void> {
		if (this.#cliFallback) {
			await this.#runCli(["thread", "send", threadId, body]);
			return;
		}
		if (mode === "steer") {
			try {
				await this.#callTool("t3_thread_send", { threadId, message: body, mode });
				return;
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				if (!/no running turn that can be steered|no steerable run|thread_not_sendable/i.test(reason)) {
					throw error;
				}
			}
		}
		await this.#callTool("t3_thread_send", { threadId, message: body, mode: "queue" });
	}

	async verify(threadId: string): Promise<boolean> {
		if (this.#cliFallback) {
			try {
				await this.#runCli(["thread", "show", threadId]);
				return true;
			} catch {
				return false;
			}
		}
		try {
			const result = await this.#callTool("t3_thread_read", { threadId });
			const thread = result.thread as Record<string, unknown> | undefined;
			return thread?.threadId === threadId || result.threadId === threadId;
		} catch {
			return false;
		}
	}

	async listThreads(): Promise<T3ThreadSummary[]> {
		if (this.#cliFallback) {
			const { stdout } = await this.#runCli(["thread", "list", "--json"]);
			return parseThreads(JSON.parse(stdout));
		}
		const result = await this.#callTool("t3_thread_list", { allProjects: true });
		return parseThreads(result);
	}

	async #readThread(threadId: string): Promise<Record<string, unknown> | undefined> {
		if (this.#cliFallback) return undefined;
		const result = await this.#callTool("t3_thread_read", { threadId });
		const thread = result.thread as Record<string, unknown> | undefined;
		return thread?.threadId === threadId ? thread : undefined;
	}

	/** Tick check without a run id: true when the thread's status is in SETTLED_STATUSES. */
	async pollSettledThread(threadId: string): Promise<boolean> {
		try {
			const thread = await this.#readThread(threadId);
			return typeof thread?.status === "string" && SETTLED_STATUSES.has(thread.status);
		} catch {
			return false;
		}
	}

	/** Polling fallback: true when t3_thread_read shows this thread's latest run in a terminal state. */
	async pollRunSettled(threadId: string, runId: string): Promise<boolean> {
		try {
			const thread = await this.#readThread(threadId);
			return thread?.latestRunId === runId && typeof thread.status === "string" && SETTLED_STATUSES.has(thread.status);
		} catch {
			return false;
		}
	}

	async #runCli(args: string[]): Promise<{ stdout: string; stderr: string }> {
		try {
			return await this.#cliRunner("t3", args, this.#timeoutMs);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(`T3 CLI failed: ${reason}`);
		}
	}

	async #readToken(): Promise<string> {
		try {
			const token = (await readFile(this.#tokenFile, "utf8")).trim();
			if (!token) throw new Error("token file is empty");
			return token;
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(`T3 token file unavailable: ${this.#tokenFile} (${reason})`);
		}
	}

	async #ensureSession(): Promise<string> {
		if (this.#sessionId !== null) return this.#sessionId;
		this.#sessionPromise ??= this.#request({
			jsonrpc: "2.0",
			id: ++this.#requestId,
			method: "initialize",
			params: {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "t3-irc-broker", version: "0.1.0" },
			},
		}, { session: true }).then(response => {
			if (response.error) {
				throw new Error(`T3 JSON-RPC error ${response.error.code}: ${response.error.message}`);
			}
			if (this.#sessionId === null) throw new Error("T3 initialize returned no session id");
		});
		try {
			await this.#sessionPromise;
		} catch (error) {
			this.#sessionPromise = null;
			throw error;
		}
		return this.#sessionId!;
	}

	async #request(body: Record<string, unknown>, opts?: { session?: boolean }): Promise<JsonRpcResponse> {
		const token = await this.#readToken();
		const controller = new AbortController();
		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				controller.abort();
				reject(new Error(`T3 request timed out after ${this.#timeoutMs}ms`));
			}, this.#timeoutMs);
		});
		try {
			const headers: Record<string, string> = {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			};
			if (!opts?.session && this.#sessionId !== null) {
				headers["Mcp-Session-Id"] = this.#sessionId;
				headers["MCP-Protocol-Version"] = "2025-06-18";
			}
			const response = await Promise.race([
				this.#fetchImpl(this.#url, {
					method: "POST",
					headers,
					body: JSON.stringify(body),
					signal: controller.signal,
				}),
				timeout,
			]);
			if (!response.ok) {
				const detail = (await response.text()).slice(0, 300);
				throw new Error(`T3 HTTP ${response.status}: ${detail}`);
			}
			if (opts?.session) {
				const sessionId = response.headers.get("mcp-session-id");
				if (sessionId) this.#sessionId = sessionId;
			}
			return parseMcpBody(await response.text());
		} finally {
			clearTimeout(timer);
		}
	}

	async #callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
		await this.#ensureSession();
		const payload = await this.#request({
			jsonrpc: "2.0",
			id: ++this.#requestId,
			method: "tools/call",
			params: { name, arguments: args },
		});
		if (payload.error) {
			throw new Error(`T3 JSON-RPC error ${payload.error.code}: ${payload.error.message}`);
		}
		if (!payload.result || typeof payload.result !== "object") {
			throw new Error(`T3 tool ${name} returned no result`);
		}
		const result = payload.result as ToolResult;
		if (result.isError === true) {
			throw new Error(`T3 tool ${name} error: ${textOf(result)}`);
		}
		return extractToolPayload(result);
	}
}

/** Merge live T3 threads into the registry while preserving broker owned fields. */
export async function refreshRegistryFromT3(
	registry: Registry,
	client: Pick<T3Client, "listThreads">,
): Promise<AgentRegistration[]> {
	const threads = await client.listThreads();
	const merged: AgentRegistration[] = [];
	for (const thread of threads) {
		const existing = registry.list().find(entry => entry.threadId === thread.threadId);
		const record: AgentRegistration = {
			id: existing?.id ?? thread.threadId,
			threadId: thread.threadId,
			provider: existing?.provider ?? "unknown",
			projectId: thread.projectId ?? existing?.projectId ?? "",
			worktreePath: thread.worktreePath ?? existing?.worktreePath ?? null,
			coordinator: existing?.coordinator ?? false,
			joined: existing?.joined ?? false,
			...(existing?.room ? { room: existing.room } : {}),
		};
		registry.register(record);
		merged.push(record);
	}
	return merged;
}
