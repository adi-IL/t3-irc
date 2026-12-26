import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const jsonMode = process.argv.includes("--json");
const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const installScript = join(scriptDir, "install.sh");
const readmePath = join(repoRoot, "README.md");

const EXPECTED_TOOLS = ["irc_history", "irc_join", "irc_roster", "irc_send", "irc_wait"];
const INSTALL_RAW_URL = "https://raw.githubusercontent.com/adi-IL/t3-irc/master/scripts/install.sh";

const tempDirs = [];
const results = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runCmd(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: 60_000,
    ...opts,
  });
}

function buildTempOriginRepo() {
  const originDir = makeTempDir("t3-irc-eval-origin-");
  cpSync(repoRoot, originDir, {
    recursive: true,
    filter: src => {
      const rel = src.slice(repoRoot.length);
      if (rel.startsWith("/.git") || rel.includes("/node_modules")) return false;
      if (rel.endsWith(".db") || rel.endsWith(".db-wal") || rel.endsWith(".db-shm")) return false;
      return true;
    },
  });
  execFileSync("git", ["init", "-b", "master"], { cwd: originDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "eval@example.invalid"], { cwd: originDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Eval"], { cwd: originDir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: originDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "eval snapshot"], { cwd: originDir, stdio: "ignore" });
  return originDir;
}

async function runCase(name, fn) {
  const start = Date.now();
  try {
    const detail = await fn();
    results.push({ name, pass: true, ms: Date.now() - start, detail: detail ?? "ok" });
  } catch (error) {
    results.push({
      name,
      pass: false,
      ms: Date.now() - start,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function extractCodeBlocks(markdown, lang) {
  const regex = new RegExp("```" + lang + "\\r?\\n([\\s\\S]*?)\\r?\\n```", "g");
  const blocks = [];
  let match;
  while ((match = regex.exec(markdown)) !== null) {
    blocks.push(match[1]);
  }
  return blocks;
}

async function testStdioToolsList() {
  const dbDir = makeTempDir("t3-irc-eval-stdio-");
  const brokerDir = join(repoRoot, "broker");
  const child = spawn(process.execPath, ["src/index.ts"], {
    cwd: brokerDir,
    env: {
      ...process.env,
      T3_CLI_FALLBACK: "1",
      BROKER_PORT: "0",
      BROKER_DB_PATH: join(dbDir, "stdio.db"),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    stdout += chunk;
  });
  child.stderr.on("data", chunk => {
    stderr += chunk;
  });

  const waitForLineCount = count =>
    new Promise((resolveWait, rejectWait) => {
      const deadline = Date.now() + 10_000;
      const tick = () => {
        const lines = stdout.split(/\r?\n/).filter(Boolean);
        if (lines.length >= count) {
          resolveWait(lines);
          return;
        }
        if (child.exitCode !== null || Date.now() > deadline) {
          rejectWait(new Error(`stdio server stopped or timed out (lines=${lines.length}, stderr=${stderr})`));
          return;
        }
        setTimeout(tick, 50);
      };
      tick();
    });

  try {
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "t3-irc-eval", version: "0.1.0" },
        },
      }) + "\n",
    );
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");

    const lines = await waitForLineCount(2);
    const init = JSON.parse(lines[0]);
    const list = JSON.parse(lines[1]);
    assert.equal(init.result?.serverInfo?.name, "t3-irc-broker");
    const tools = (list.result?.tools ?? []).map(t => t.name).sort();
    assert.deepEqual(tools, EXPECTED_TOOLS);
    child.stdin.end();
    child.kill("SIGTERM");
    const exit = await new Promise((resolveExit, rejectExit) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        rejectExit(new Error("stdio server did not exit after SIGTERM"));
      }, 5_000);
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolveExit({ code, signal });
      });
    });
    if (process.platform === "win32") {
      assert.equal(exit.code, null, `expected null exit code after win32 SIGTERM, got code=${exit.code} signal=${exit.signal}`);
      assert.equal(exit.signal, "SIGTERM", `expected SIGTERM signal on win32 shutdown, got code=${exit.code} signal=${exit.signal}`);
    } else {
      assert.equal(exit.code, 0, `expected exit 0, got code=${exit.code} signal=${exit.signal}`);
      assert.equal(exit.signal, null, `expected null signal, got ${exit.signal}`);
    }
    return `tools=${tools.join(",")}`;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
}

try {
  const originRepo = buildTempOriginRepo();
  const cloneTarget = join(makeTempDir("t3-irc-eval-clone-parent-"), "t3-irc");

  await runCase("install.sh --help prints usage", () => {
    const res = runCmd("bash", [installScript, "--help"]);
    assert.equal(res.status, 0, res.stderr);
    for (const flag of ["--dir", "--repo", "--port", "--skip-tests", "--skip-smoke"]) {
      assert.ok(res.stdout.includes(flag), `missing ${flag} in help output`);
    }
  });

  await runCase("install.sh rejects unknown flag", () => {
    const res = runCmd("bash", [installScript, "--bogus-flag"]);
    assert.notEqual(res.status, 0, "expected non-zero exit");
    assert.match(res.stderr, /unknown option/i);
  });

  await runCase("install.sh rejects invalid port 0", () => {
    const res = runCmd("bash", [installScript, "--port", "0"]);
    assert.notEqual(res.status, 0, "expected non-zero exit");
    assert.match(res.stderr, /invalid port/i);
  });

  await runCase("install.sh rejects Node < 22.19", () => {
    const fakeBin = makeTempDir("t3-irc-eval-node20-");
    const fakeNode = join(fakeBin, "node");
    writeFileSync(fakeNode, '#!/usr/bin/env bash\necho "v20.11.0"\n');
    chmodSync(fakeNode, 0o755);
    const res = runCmd("bash", [installScript, "--skip-tests", "--skip-smoke"], {
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` },
    });
    assert.notEqual(res.status, 0, "expected non-zero exit for Node 20");
    assert.match(res.stderr, /22\.19/);
  });

  await runCase("install.sh refuses non-empty non-t3-irc directory", () => {
    const target = makeTempDir("t3-irc-eval-nonempty-");
    const sentinel = join(target, "keep.txt");
    writeFileSync(sentinel, "do not touch\n");
    const res = runCmd("bash", [installScript, "--dir", target, "--skip-tests", "--skip-smoke"]);
    assert.notEqual(res.status, 0, "expected non-zero exit");
    assert.equal(readFileSync(sentinel, "utf8"), "do not touch\n");
  });

  await runCase("install.sh fresh stdin-piped clone runs npm ci, tests, and smoke", () => {
    const scriptBytes = readFileSync(installScript, "utf8");
    const res = runCmd("bash", ["-s", "--", "--dir", cloneTarget, "--repo", `file://${originRepo}`], {
      input: scriptBytes,
      timeout: 120_000,
    });
    assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.ok(existsSync(join(cloneTarget, "broker/node_modules")), "broker/node_modules missing");
    assert.match(res.stdout, /pass 65/);
    assert.match(res.stdout, /tools\/list: ok/);
    assert.match(res.stdout, /http:\/\/127\.0\.0\.1:4100\/mcp/);
    assert.match(res.stdout, /T3_TOKEN_FILE/);
    assert.match(res.stdout, /T3_CLI_FALLBACK=1/);
    assert.match(res.stdout, /~\/\.pi\/agent\/mcp\.json/);
    return "cloned, installed, 65 tests pass, smoke pass";
  });

  await runCase("install.sh is idempotent on existing checkout", () => {
    const res = runCmd("bash", [installScript, "--dir", cloneTarget, "--skip-tests", "--skip-smoke", "--port", "4199"], {
      timeout: 120_000,
    });
    assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.match(res.stdout, /Using existing t3-IRC checkout/);
    assert.match(res.stdout, /Skipping broker tests/);
    assert.match(res.stdout, /Skipping HTTP MCP smoke test/);
    assert.match(res.stdout, /http:\/\/127\.0\.0\.1:4199\/mcp/);
  });

  await runCase("README.md has valid copy-paste snippets and install artifacts", () => {
    const readme = readFileSync(readmePath, "utf8");
    assert.ok(!readme.includes("<repo-url>"), "found stale <repo-url> placeholder");
    assert.ok(readme.includes(INSTALL_RAW_URL), "missing raw install.sh URL");
    assert.ok(readme.includes("t3 mcp url"), "missing t3 mcp url guidance");
    assert.ok(readme.includes("T3_MCP_URL"), "missing T3_MCP_URL");
    assert.ok(readme.includes("T3_TOKEN_FILE"), "missing T3_TOKEN_FILE");
    assert.ok(readme.includes("T3_CLI_FALLBACK=1"), "missing T3_CLI_FALLBACK=1");
    assert.ok(readme.includes("~/.pi/agent/mcp.json"), "missing Pi manual config path");
    assert.ok(readme.includes("~/.omp/agent/mcp.json"), "missing oh-my-pi config path");
    assert.match(readme, /stdio.*separate|each session.*own|do not share.*registry/is, "missing stdio isolation note");

    const jsonBlocks = extractCodeBlocks(readme, "json");
    assert.ok(jsonBlocks.length >= 1, "expected at least one JSON block in README.md");
    let foundHttpConfig = false;
    for (const block of jsonBlocks) {
      const parsed = JSON.parse(block);
      const server = parsed?.mcpServers?.["t3-irc"];
      if (server?.url === "http://127.0.0.1:4100/mcp") foundHttpConfig = true;
    }
    assert.ok(foundHttpConfig, "no README JSON block sets mcpServers.t3-irc.url to http://127.0.0.1:4100/mcp");

    const textBlocks = extractCodeBlocks(readme, "text");
    assert.ok(textBlocks.length >= 2, "expected copy-paste agent install prompt and round-trip prompt text blocks");
    const combinedPrompts = textBlocks.join("\n");
    for (const required of [
      "scripts/install.sh",
      "t3_mcp_server_update",
      "T3_TOKEN_FILE",
      "irc_join",
      "threadId",
      "provider",
      "projectId",
      "worktreePath",
      "coordinator",
      "irc_send",
      "delivery",
      "steer",
      "irc_wait",
    ]) {
      assert.ok(combinedPrompts.includes(required), `README prompts missing required token: ${required}`);
    }
    return `${jsonBlocks.length} valid JSON block(s), ${textBlocks.length} prompt block(s)`;
  });

  await runCase("stdio broker answers initialize and tools/list with all 5 tools", testStdioToolsList);
} finally {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
}

const passed = results.filter(r => r.pass).length;
const failed = results.length - passed;

if (jsonMode) {
  console.log(JSON.stringify({ passed, failed, total: results.length, results }, null, 2));
} else {
  for (const r of results) {
    if (r.pass) {
      console.log(`PASS  ${r.name} (${r.ms} ms) ${r.detail !== "ok" ? `- ${r.detail}` : ""}`);
    } else {
      console.log(`FAIL  ${r.name} (${r.ms} ms) - ${r.error}`);
    }
  }
  console.log(`---\n${passed}/${results.length} eval cases passed, ${failed} failed.`);
}

if (failed > 0) process.exit(1);
