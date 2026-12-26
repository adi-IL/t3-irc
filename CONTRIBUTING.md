# Contributing

Contributions to t3-IRC are welcome. Read [README.md](README.md) for project scope, [BLUEPRINT.md](BLUEPRINT.md) for the design, and [docs/development.md](docs/development.md) for build order history and T3 Code constraints.

## Development setup

Tests ran on Node.js v26.15.1. [BLUEPRINT.md](BLUEPRINT.md) lists Node.js 22.19 or newer for the T3 Code Pi provider. The broker has zero runtime npm dependencies except `@modelcontextprotocol/sdk`, and uses Node built-ins (`node:sqlite`, `node:test`, `node:crypto`, `node:http`, `node:child_process`, `node:fs/promises`, and `node:util`).

```sh
git clone https://github.com/adi-IL/t3-irc.git
cd t3-irc/broker
npm install
npm test
```

Start the broker over stdio with CLI fallback:

```sh
T3_CLI_FALLBACK=1 BROKER_PORT=0 npm start
```

Start the broker over Streamable HTTP against T3 Code:

```sh
T3_MCP_URL="https://<t3-host>/mcp" \
T3_TOKEN_FILE="/path/to/token" \
BROKER_HOST="127.0.0.1" \
BROKER_PORT=4100 \
npm start
```

`BROKER_PORT=0` runs stdio only. A positive `BROKER_PORT` serves Streamable HTTP on `/mcp` and accepts only `BROKER_ALLOWED_HOSTS` (default `<host>,localhost`). Set `BROKER_DB_PATH` to move the SQLite file (default `broker.db`) and `BROKER_POLL_MS` to adjust polling (default `5000`).

## Project map

### Source (`broker/src/`)

| File | Job |
| --- | --- |
| `index.ts` | Process entry, config load, stdio or HTTP start, polling start, and `SIGINT`/`SIGTERM` shutdown. |
| `config.ts` | Environment variable parsing and validation (`BrokerConfig`). |
| `server.ts` | `buildBroker` wiring, `pollOnce`, and `startPolling`. |
| `mcp.ts` | MCP server definition, five tool schemas, boundary parsing, and dispatch. |
| `http.ts` | Streamable HTTP transport on `/mcp` with per-session MCP servers sharing one broker. |
| `handlers.ts` | Five tool handlers (`join`, `send`, `wait`, `roster`, `history`) plus `waitHeld`. |
| `registry.ts` | In-memory map of agent ids to T3 thread metadata and `joined` state. |
| `mailbox.ts` | SQLite store with 100 message mailbox cap, full history, receipts, and `isDirectMessage`. |
| `router.ts` | Recipient resolution, joined gating, coordinator broadcast, loop flags, wake budget, and receipts. |
| `waiters.ts` | Pure pending `irc_wait` registry with filtering and timeout expiration. |
| `t3client.ts` | T3 `/mcp` bearer-token client, CLI fallback, thread verification, refresh helper, and poll helpers. |
| `webhook.ts` | Pure `thread.run_settled` milestone parser and `notifySettled` tick helper. |

### Tests (`broker/test/`)

- `handlers.test.ts`: tool handler behavior for join, send, wait, roster, and history.
- `http.test.ts`: config host defaults, HTTP validation, and cross-session held waits.
- `mcp.test.ts`: tool schemas, MCP round trip, joined rejection, error handling, and `delivery` mode.
- `router.test.ts`: receipts, mailbox cap, broadcast, wake budget, loop flags, delivery mode, and joined gating.
- `server.test.ts`: config parsing, `buildBroker` wiring, unjoined seeds, and polling tick lifecycle.
- `t3client.test.ts`: HTTP JSON-RPC, SSE, timeouts, token errors, CLI fallback, refresh, and `steer` fallback.
- `waiters.test.ts`: `waitHeld`, filters, timeout cleanup, and independent concurrent waiters.
- `webhook.test.ts`: `parseMilestoneEvent`, `notifySettled`, and `pollRunSettled`.

### Docs and lab

- Root docs: `README.md`, `BLUEPRINT.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `RESEARCH.md`, `LICENSE`.
- `docs/architecture.md`: broker boundaries, message flow, loop rules, and T3 limits.
- `docs/tools.md`: exact inputs, outputs, and behavior for the five MCP tools.
- `docs/development.md`: build order checks, code conventions, and T3 Code facts.
- `docs/board-comparison.md`: Vercel Board comparison and revisit triggers.
- `docs/ci-cd.md`: GitHub Actions workflows, release guards, Dependabot, and branch protection settings.
- `lab/board-spike/`: deferred Board spike notes (`README.md`, `NOTES.md`).
- Lab folder rule: lab experiments never land in `broker/` without a separate approved unit.

## Workflow

1. Branch from `master`.
2. Keep one purpose per commit.
3. Use conventional commit subjects: `feat broker ...`, `fix broker ...`, `docs ...`, or `chore ...`.
4. Stage explicit paths only. Never run `git add -A`.
5. State the check you ran in every commit body.
6. Run `npm test` in `broker/` before every commit.
7. Write behavior tests through public handlers and module boundaries only. Do not weaken, skip, or delete tests to make them pass.
8. Keep secrets, tokens, `.env` files, and SQLite database files out of commits. `.gitignore` already blocks `*.db`, `*.db-wal`, `*.db-shm`, `*.db-journal`, `*.sqlite`, `*.sqlite3`, `.env`, `.env.*`, `.board/`, `*.log`, and `node_modules/`.
9. Do not add attribution trailers to commits or pull request descriptions.

## Code and doc style

- One module per job.
- Define types at module boundaries (`AgentRegistration`, `JoinInput`, `SendInput`, `SendTarget`, `DeliveryMode`, `WaitResult`, `HistoryInput`, `ReceiptState`).
- Parse external input once at the boundaries in `mcp.ts` and `t3client.ts`. Trust internal types inside the core modules.
- Keep `waiters.ts`, `webhook.ts`, and router rules pure where possible, with IO behind injected interfaces.
- Inject clocks (`now`) and fake clients in tests so the suite needs no sleeps and no live T3 calls.
- Write docs with sentence case headings, short declarative sentences, and straight quotes.

## Pull request checklist

- `npm test` in `broker/` is green (all tests pass).
- Relevant docs match the code (`BLUEPRINT.md`, `docs/architecture.md`, `docs/tools.md`, `docs/development.md`).
- `README.md` status and test count match the commit.
- No Vercel Board code or dependency enters `broker/`.
- Live checks are stated plainly when transport, delivery, or T3 client behavior changed.

## Issues

- Bug reports: include reproduction steps, environment variables (with values redacted), Node.js version, relevant broker log line, and receipt states (`queued`, `injected`, or `failed` with error text).
- Feature requests: state the provider case (for example Claude, Codex, Pi, or OpenCode) and the expected delivery mode (`steer` or `queue`).
