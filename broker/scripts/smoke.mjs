import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EXPECTED_TOOLS = ["irc_history", "irc_join", "irc_roster", "irc_send", "irc_wait"];
const EXPECTED_SERVER_NAME = "t3-irc-broker";
const START_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 5_000;

const scriptDir = dirname(fileURLToPath(import.meta.url));
const brokerDir = resolve(scriptDir, "..");
const pkg = JSON.parse(readFileSync(join(brokerDir, "package.json"), "utf8"));
const expectedVersion = pkg.version;

const host = process.env.BROKER_HOST || "127.0.0.1";
const rawPort = process.env.BROKER_PORT ?? "34567";
const port = Number(rawPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
	throw new Error(`BROKER_PORT must be an integer between 1 and 65535 for HTTP smoke test, got: ${rawPort}`);
}

const tempDir = process.env.BROKER_DB_PATH ? null : mkdtempSync(join(tmpdir(), "t3-irc-smoke-"));
const dbPath = process.env.BROKER_DB_PATH || join(tempDir, "broker.db");
const expectedListeningLine = `t3-irc broker listening on http://${host}:${port}/mcp`;
const url = `http://${host}:${port}/mcp`;

let stdout = "";
let stderr = "";

const child = spawn(process.execPath, ["src/index.ts"], {
	cwd: brokerDir,
	env: {
		...process.env,
		T3_CLI_FALLBACK: "1",
		BROKER_HOST: host,
		BROKER_PORT: String(port),
		BROKER_DB_PATH: dbPath,
	},
	stdio: ["ignore", "pipe", "pipe"],
});

const exitPromise = new Promise((resolveExit, rejectExit) => {
	child.once("error", rejectExit);
	child.once("exit", (code, signal) => resolveExit({ code, signal }));
});

function waitForListeningLine() {
	return new Promise((resolveReady, rejectReady) => {
		let settled = false;
		let lineBuffer = "";

		const finish = fn => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			child.stderr.off("data", onStderr);
			child.stdout.off("data", onStdout);
			child.off("error", onError);
			child.off("exit", onExit);
			fn();
		};

		const onStdout = chunk => {
			stdout += chunk.toString("utf8");
		};

		const onStderr = chunk => {
			const text = chunk.toString("utf8");
			stderr += text;
			lineBuffer += text;
			const lines = lineBuffer.split(/\r?\n/);
			lineBuffer = lines.pop() ?? "";
			if (lines.some(line => line.trim() === expectedListeningLine)) {
				finish(() => resolveReady());
			}
		};

		const onError = error => finish(() => rejectReady(error));
		const onExit = (code, signal) => {
			finish(() =>
				rejectReady(
					new Error(
						`Broker exited before listening (code=${code}, signal=${signal}).\nstderr:\n${stderr}\nstdout:\n${stdout}`,
					),
				),
			);
		};

		const timer = setTimeout(() => {
			finish(() =>
				rejectReady(
					new Error(
						`Timed out after ${START_TIMEOUT_MS}ms waiting for "${expectedListeningLine}".\nstderr:\n${stderr}\nstdout:\n${stdout}`,
					),
				),
			);
		}, START_TIMEOUT_MS);

		child.stdout.on("data", onStdout);
		child.stderr.on("data", onStderr);
		child.once("error", onError);
		child.once("exit", onExit);
	});
}

async function stopChild() {
	if (child.exitCode !== null || child.signalCode !== null) {
		return exitPromise;
	}
	child.kill("SIGTERM");
	let timer;
	try {
		return await Promise.race([
			exitPromise,
			new Promise((_, reject) => {
				timer = setTimeout(() => {
					child.kill("SIGKILL");
					reject(new Error(`Broker did not exit within ${STOP_TIMEOUT_MS}ms after SIGTERM.`));
				}, STOP_TIMEOUT_MS);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

async function postJsonRpc(body, sessionId) {
	const headers = {
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		Connection: "close",
	};
	if (sessionId) headers["mcp-session-id"] = sessionId;
	const response = await fetch(url, {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
	const text = await response.text();
	let json;
	try {
		json = JSON.parse(text);
	} catch (error) {
		throw new Error(`Expected JSON response from ${body.method} (HTTP ${response.status}), got: ${text}`, {
			cause: error,
		});
	}
	return { response, json };
}

try {
	await waitForListeningLine();
	console.log(`listening: ${expectedListeningLine}`);

	const init = await postJsonRpc({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "t3-irc-smoke", version: expectedVersion },
		},
	});
	assert.equal(init.response.status, 200, `initialize returned HTTP ${init.response.status}`);
	const sessionId = init.response.headers.get("mcp-session-id");
	assert.ok(sessionId && sessionId.length > 0, "initialize response missing mcp-session-id header");
	const serverInfo = init.json?.result?.serverInfo;
	assert.equal(serverInfo?.name, EXPECTED_SERVER_NAME, `unexpected serverInfo.name: ${serverInfo?.name}`);
	assert.equal(serverInfo?.version, expectedVersion, `unexpected serverInfo.version: ${serverInfo?.version}`);
	console.log(`initialize: ok name=${serverInfo.name} version=${serverInfo.version} session=${sessionId}`);

	const list = await postJsonRpc(
		{
			jsonrpc: "2.0",
			id: 2,
			method: "tools/list",
		},
		sessionId,
	);
	assert.equal(list.response.status, 200, `tools/list returned HTTP ${list.response.status}`);
	const tools = list.json?.result?.tools;
	assert.ok(Array.isArray(tools), "tools/list response missing tools array");
	const toolNames = tools.map(tool => tool.name).sort();
	assert.deepEqual(toolNames, EXPECTED_TOOLS, `unexpected tools list: ${toolNames.join(", ")}`);
	console.log(`tools/list: ok tools=${toolNames.join(",")}`);

	const exit = await stopChild();
	if (process.platform === "win32") {
		// On Windows, child.kill("SIGTERM") terminates the process without running JS signal handlers.
		assert.equal(exit.code, null, `expected null exit code after win32 SIGTERM, got code=${exit.code} signal=${exit.signal}`);
		assert.equal(exit.signal, "SIGTERM", `expected SIGTERM signal on win32 shutdown, got code=${exit.code} signal=${exit.signal}`);
	} else {
		assert.equal(exit.code, 0, `expected clean exit code 0 after SIGTERM, got code=${exit.code} signal=${exit.signal}`);
		assert.equal(exit.signal, null, `expected null signal after clean SIGTERM shutdown, got ${exit.signal}`);
	}
	console.log(`shutdown: ok code=${exit.code} signal=${exit.signal}`);
} finally {
	if (child.exitCode === null && child.signalCode === null) {
		try {
			await stopChild();
		} catch {
			// Best-effort cleanup if the smoke assertion already failed.
		}
	}
	if (tempDir) {
		rmSync(tempDir, { recursive: true, force: true });
	}
}
