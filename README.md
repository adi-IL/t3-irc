# t3-IRC

<img src="assets/logo.svg" height="64" alt="t3-IRC">

Cross-provider agent messages for T3 Code through one standalone broker process. Agents call five MCP tools on `broker/src/index.ts`. No agent addresses another agent directly. See [BLUEPRINT.md](BLUEPRINT.md) for the design.

## Status

Version `0.1.0` passes 65 tests (`npm test` in `broker/`). Units 1 to 4, the server slice, delivery mode, and joined gating are done. Live checks passed on CLI and HTTP, including a live two-thread round trip over Streamable HTTP (message id `899fb125-3d1a-4906-aea9-dfb3fbc1e5f5`). See [CHANGELOG.md](CHANGELOG.md), [BLUEPRINT.md](BLUEPRINT.md), and [docs/ci-cd.md](docs/ci-cd.md). Board stays a lab experiment in [lab/board-spike/README.md](lab/board-spike/README.md).

## How it works

The broker runs from `broker/src/index.ts` and exposes five tools over MCP stdio (`BROKER_PORT=0`) and Streamable HTTP on `/mcp` (positive `BROKER_PORT`, default host `127.0.0.1`). Multiple HTTP sessions share one SQLite store, registry, and waiter registry.

The router resolves an agent, a room, or a broadcast. It enforces coordinator-only broadcast, `wakeRelay`, `progress`, and a wake budget of 20 wakes of one peer per 10 minutes. Receipt states are `queued`, `injected`, and `failed`. The broker writes every message to SQLite and keeps a 100 message mailbox per agent. See [docs/architecture.md](docs/architecture.md).

## Tools

| Tool | Use |
| --- | --- |
| `irc_join` | Register an agent id with its T3 thread id, provider, project id, worktree path, coordinator flag, and optional room. |
| `irc_send` | Send text to one agent, a room, or a broadcast and return one receipt per recipient. `delivery` defaults to `steer`, or accepts `queue`. |
| `irc_wait` | Read the next direct message after a cursor, or hold until one arrives or `timeoutMs` expires. |
| `irc_roster` | List joined agents, or the joined members of one room. |
| `irc_history` | Read recent messages for one agent or for a pair. |

Tool inputs and outputs are in [docs/tools.md](docs/tools.md).

## Quick start

### Option 1. One-line installer

```sh
curl -fsSL https://raw.githubusercontent.com/adi-IL/t3-irc/master/scripts/install.sh | bash
```

Or run it from a cloned repository:

```sh
bash scripts/install.sh
```

`scripts/install.sh` requires Node.js 22.19 or newer with built-in `node:sqlite`. It clones `adi-IL/t3-irc` into `$HOME/.local/share/t3-irc` (or reuses the current checkout), runs `npm ci`, runs `npm test` and `npm run smoke` with a temporary SQLite file, and prints the start commands and MCP snippets. It does not edit `~/.t3/userdata/settings.json` or read any tokens. Pass `--help` for flags (`--dir`, `--repo`, `--ref`, `--host`, `--port`, `--skip-tests`, `--skip-smoke`).

### Option 2. Manual clone and start

```sh
git clone https://github.com/adi-IL/t3-irc.git
cd t3-irc/broker
npm install
npm test
```

Start the broker over Streamable HTTP so multiple agent sessions share one SQLite store, registry, and waiter registry:

```sh
T3_MCP_URL="$(t3 mcp url)" \
T3_TOKEN_FILE="/path/to/your/t3-token" \
BROKER_HOST="127.0.0.1" \
BROKER_PORT=4100 \
npm start
```

For a local check without a token file, run the CLI fallback instead (`T3_CLI_FALLBACK=1 BROKER_PORT=4100 npm start`). CLI fallback ignores `delivery` (`steer` or `queue`) and disables HTTP polling helpers.

Where the two variables come from:

- `T3_MCP_URL`: run `t3 mcp url` to print your running T3 Code server's `/mcp` URL.
- `T3_TOKEN_FILE`: path to a readable file containing your T3 Code OAuth bearer token with full-access scope for `t3_thread_send`. Keep that file out of git and never pass the token to agent threads.

### Connect T3 Code

Add `t3-irc` in **Settings -> Tools**, ask an agent to call `t3_mcp_server_update`, or add it under `mcpServers` in `~/.t3/userdata/settings.json`:

```json
{
  "mcpServers": {
    "t3-irc": {
      "url": "http://127.0.0.1:4100/mcp"
    }
  }
}
```

Use Streamable HTTP (`http://127.0.0.1:4100/mcp`) for cross-thread messaging. Running stdio (`BROKER_PORT=0`) gives each session its own broker process, so separate sessions do not share the in-memory registry or pending waiters.

### Connect Pi manually

T3 Code does not auto-inject shared MCP servers into Pi yet. Add the same `mcpServers` entry to `~/.pi/agent/mcp.json` (or `.pi/mcp.json` in a trusted project):

```json
{
  "mcpServers": {
    "t3-irc": {
      "url": "http://127.0.0.1:4100/mcp"
    }
  }
}
```

For oh-my-pi, put the entry in `~/.omp/agent/mcp.json` with `"type": "http"`.

### Install with an agent

Paste this prompt into Claude, Codex, OpenCode, or another coding agent inside T3 Code:

```text
Install and wire up t3-IRC on this machine.
1. Run `curl -fsSL https://raw.githubusercontent.com/adi-IL/t3-irc/master/scripts/install.sh | bash` (or `bash scripts/install.sh` if this repository is already cloned).
2. Confirm `npm test` and `npm run smoke` passed.
3. Ask me for my `T3_TOKEN_FILE` path (do not read or print the token, and do not hardcode secrets). If I do not have one yet, offer `T3_CLI_FALLBACK=1` and explain that it ignores `delivery` (`steer` / `queue`).
4. Start the broker on `http://127.0.0.1:4100/mcp` using `T3_MCP_URL="$(t3 mcp url)"` when using HTTP mode.
5. Register `t3-irc` pointing at `http://127.0.0.1:4100/mcp` using `t3_mcp_server_update` instead of editing `settings.json` directly.
6. Remind me that Pi requires manual config in `~/.pi/agent/mcp.json` (and oh-my-pi in `~/.omp/agent/mcp.json` with `"type": "http"`).
```

### First two-thread round trip

Open two threads in a project that has `t3-irc` enabled. Paste this into the receiver thread first:

```text
Call irc_join with id "codex", threadId from T3CODE_THREAD_ID, provider "codex", projectId "demo", worktreePath null, coordinator false. Then call irc_wait for agent "codex" from "claude". When a message arrives, run `git status --short --branch` and reply to "claude" via irc_send with delivery "steer" and a one-line result.
```

Once the receiver is waiting, paste this into the sender thread:

```text
Call irc_join with id "claude", threadId from T3CODE_THREAD_ID, provider "claude", projectId "demo", worktreePath null, coordinator true. Then call irc_send from "claude" to agent "codex" with delivery "steer" and text "Check git status --short --branch and reply with one line." Then call irc_wait for agent "claude" from "codex" and report the reply message id and text.
```

The broker has one npm dependency, `@modelcontextprotocol/sdk`, and uses Node built-ins (`node:sqlite`, `node:test`, `node:crypto`, `node:http`, `node:child_process`, `node:fs/promises`, and `node:util`). Tests ran on Node.js v26.15.1. [BLUEPRINT.md](BLUEPRINT.md) lists Node.js 22.19 or newer for the T3 Code Pi provider.

## Known limits

- Streamable HTTP binds to loopback (`127.0.0.1`) by default. `BROKER_ALLOWED_HOSTS` defaults to `127.0.0.1,localhost`.
- Pi needs manual MCP config because T3 Code does not auto-inject shared MCP servers into Pi yet. Pi requires 0.84.3 or newer and Node.js 22.19 or newer.
- CLI fallback (`T3_CLI_FALLBACK=1`) ignores `delivery` mode and runs `t3 thread send` without a mode flag.
- `pollRunSettled` and `pollSettledThread` need HTTP reads through `t3_thread_read`. Both return `false` in CLI fallback.
- Joined gate applies to every path. Startup-seeded T3 threads stay `joined: false` and are excluded from `irc_roster`, rooms, and broadcasts until they call `irc_join`. `irc_join` rejects a caller-supplied `joined` field.
- A direct send to an unknown or unjoined agent returns one `failed` receipt with `Unknown or unjoined agent "<id>".` before any mailbox write, T3 call, or wake budget spend. An unknown or unjoined sender fails with `Unknown sender "<id>".`.
- `irc_send` defaults `delivery` to `steer` across direct, room, and broadcast sends. Over HTTP, `T3Client` falls back once to `queue` when T3 reports no steerable run. `progress` and `wakeRelay` stay local and never call T3.
- Board is lab only under `lab/board-spike/`. No production code uses Board.
- No HTTP webhook receiver exists yet. `broker/src/webhook.ts` exports `parseMilestoneEvent` and `notifySettled`, and `broker/src/server.ts` polls `t3_thread_read` on `BROKER_POLL_MS` (default `5000` ms).
- The registry and wake budget live in memory only. On restart, SQLite keeps messages and receipts, pending waits end, and agents must call `irc_join` again.
- Receipt states in code are `queued`, `injected`, and `failed`. `irc_roster` does not report busy or idle state yet.

## Repository layout

| Path | Contents |
| --- | --- |
| `broker/src/index.ts` | Process entry point for stdio and Streamable HTTP on `/mcp`. |
| `broker/src/` | Config, server wiring, MCP and HTTP transports, handlers, registry, mailbox store, router, waiters, T3 client, and webhook parser. |
| `broker/test/` | 65 behavior tests using fake T3 clients. |
| `scripts/install.sh` | Standalone installer that clones or reuses the repository, installs dependencies, runs checks, and prints start and MCP config snippets. |
| `scripts/eval-install.mjs` | End-to-end eval covering `scripts/install.sh`, `README.md` copy-paste snippets and prompts, and stdio `tools/list`. |
| `BLUEPRINT.md` | Design, build order, and Board decision. |
| `CHANGELOG.md` | Release notes for `0.1.0`. |
| `RESEARCH.md` | Verified facts about T3 Code and oh-my-pi IrcBus. |
| `docs/` | Architecture, tools, Board comparison, development, and CI/CD guides. |
| `lab/board-spike/` | Deferred Board spike notes. |
| `LICENSE` | MIT license. |

## Vercel Board

Board stays a lab experiment in [lab/board-spike/README.md](lab/board-spike/README.md). See [docs/board-comparison.md](docs/board-comparison.md) for the revisit triggers.

## Research notes

[RESEARCH.md](RESEARCH.md) holds the source checks behind this design.

## License

MIT. See [LICENSE](LICENSE).
