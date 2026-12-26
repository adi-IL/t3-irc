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

```sh
git clone <repo-url>
cd t3-irc/broker
npm install
npm test
T3_CLI_FALLBACK=1 BROKER_PORT=0 npm start
```

Replace `<repo-url>` with the repository URL once published. `BROKER_PORT=0` runs stdio only. Set `BROKER_PORT=4100` to serve Streamable HTTP at `http://127.0.0.1:4100/mcp`. Remove `T3_CLI_FALLBACK=1` and set `T3_MCP_URL` and `T3_TOKEN_FILE` to talk to T3 Code over HTTP MCP.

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
