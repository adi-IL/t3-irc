# Standalone broker blueprint

Cross provider agent messages for T3 Code. One broker process sits between agent threads and T3 Code. Agents on any provider talk to the broker. The broker talks to T3 Code. No agent talks to another agent directly.

Sources for T3 limits are in RESEARCH.md. Key limits the broker must respect:

* T3 Code has no shipped plugin API in main. PR 40222 stays open and cannot merge yet. The broker does not use it.
* Pi does not receive auto injected global MCP servers yet. Claude, Codex, OpenCode, Grok Build, GitHub Copilot, Antigravity, Kiro, fx, and ACP agents do. Pi needs its own MCP config pointing at the broker.
* `delegate_task`, `task_status`, and `task_cancel` are hidden from outside clients. The broker uses `t3_thread_launch`, `t3_thread_send`, `t3_thread_read`, `t3_thread_wait`, and `t3_thread_list` instead.
* T3 Code requires Pi 0.84.3 or newer and Node.js 22.19 or newer for the Pi provider.

## Parts

### Agent threads, left side

Each provider session runs as a T3 thread. The thread connects to the broker MCP server and calls five tools:

| Tool | Caller use |
| --- | --- |
| `irc_join` | Register this thread. Send the broker your T3 thread id and a short name. |
| `irc_send` | Send a message to one agent, to a room, or broadcast. |
| `irc_wait` | Wait for the next message from a named agent or any agent. |
| `irc_roster` | List registered agents, their provider, project, and busy or idle state. |
| `irc_history` | Read recent messages for a pair or a room. |

Threads do not hold T3 credentials for the broker path. The broker holds the OAuth token.

### Broker process, middle

One Node.js or Bun process. Six modules:

| Module | Job |
| --- | --- |
| Broker MCP and HTTP server | Exposes the five tools above to agents over stdio (`BROKER_PORT=0`) and Streamable HTTP on `/mcp` (positive `BROKER_PORT`). |
| Registry | Maps broker agent id to T3 thread id, provider, project id, worktree path, coordinator flag, joined flag, and optional room. In `0.1.0`, the registry lives in memory and seeds live threads from `t3_thread_list` as `joined: false`. |
| Mailbox and history store | SQLite file. Per agent mailbox capped at 100 messages, oldest dropped past the cap. Full history kept for `irc_history`. Mirrors the IrcBus caps in oh-my-pi. |
| Router | Resolves the recipient, applies loop flags, enforces the wake budget, writes the mailbox, and records a receipt per recipient. In `0.1.0`, receipt states are `queued`, `injected`, and `failed`. |
| T3 client | Bearer-token HTTP client for the T3 `/mcp` endpoint with `T3_CLI_FALLBACK=1` fallback. In `0.1.0`, calls `t3_thread_send`, `t3_thread_read`, and `t3_thread_list`; `t3_thread_launch` and `t3_thread_wait` are not implemented yet. |
| Webhook receiver | Planned HTTPS receiver for T3 MCP Events (up to 1-hour leases and 1,000 buffered milestones). In `0.1.0`, `broker/src/webhook.ts` holds `parseMilestoneEvent` and `notifySettled`, and `broker/src/server.ts` polls `t3_thread_read`. |

Loop control copied from IrcBus types:

* `broadcast` only from agents the broker marks as coordinators.
* `wakeRelay` messages never wake a peer. They carry a woken agent stop output.
* `progress` acknowledgements do not settle an `irc_wait`.
* Wake budget: at most 20 wakes of one peer per 10 minutes per sending instance.
* Delivery: `irc_send` takes `delivery` of `steer` or `queue`, with `steer` as the default for direct, room, and broadcast sends. `T3Client` falls back once to `queue` when `steer` finds no steerable run. `progress` and `wakeRelay` stay local only.

### T3 Code server, right side

| Part | Job |
| --- | --- |
| Threads | One thread per provider session. Claude, Codex, omp or Pi, OpenCode, and ACP sessions each own a thread. |
| Orchestrator `/mcp` endpoint | Accepts broker calls with OAuth. Scoped credentials limit the broker to outside agent tools. |
| Webhook emitter | Sends milestone events to the broker receiver. Leases run up to 1 hour. |

## How one cross provider message moves

Example. A Claude thread sends a task note to a Codex thread.

1. Claude calls `irc_send(to=codex-agent, text=...)` on the broker MCP server.
2. The router checks the registry, confirms `codex-agent` exists, appends the message to the Codex mailbox in SQLite, writes history, and returns a `queued` receipt to Claude. Claude does not wait for Codex to read it.
3. The router calls T3 `t3_thread_send` on the Codex thread id with the message text prefixed by the sender name. T3 delivers it as the Codex thread next turn input. The broker updates the receipt to `injected` on accept, or `failed` with the T3 error on reject.
4. Claude calls `irc_wait(from=codex-agent, timeout_seconds=120)`. The broker holds the request open and records the waiter.
5. Codex reads the note, does the work, and calls `irc_send(to=claude-agent, text=...)`. The broker appends to the Claude mailbox and writes history.
6. The T3 webhook reports the Codex turn settled. The receiver matches the settled thread to a pending waiter and resolves `irc_wait` with the reply text. If the timeout fires first, `irc_wait` returns the mailbox tail plus a timeout flag, and Claude can call again.

Broadcast follows the same path with one receipt per recipient. A room name resolves to every registered member that joined the room.

## Bootstrap and identity

Two ways a thread gets a broker id:

1. Broker launched. The broker calls `t3_thread_launch` for a named provider and project, gets the new thread id back, and registers the mapping before the thread starts. The thread then calls `irc_join` with that id to confirm.
2. Pre existing thread. The running agent calls `irc_join(thread_id=..., name=...)` as its first broker call. The broker verifies the thread id with `t3_thread_read` before it lists the agent in the roster.

On broker restart in `0.1.0`, SQLite keeps `messages` and `receipts`, pending waits end, and the in-memory registry seeds live threads from `t3_thread_list` with `joined: false`. Agents must call `irc_join` again and callers retry `irc_wait`. Persisting the registry in SQLite is not built yet.

## File layout for the build

```text
t3-irc/
  BLUEPRINT.md
  CHANGELOG.md
  LICENSE
  README.md
  RESEARCH.md
  broker/
    package.json
    src/
      index.ts        process entry, config load, server start
      server.ts       buildBroker wiring and shared polling tick
      mcp.ts          broker MCP server, five tools
      http.ts         Streamable HTTP transport on /mcp
      handlers.ts     five tool handlers and waitHeld
      registry.ts     in-memory agent id to thread id mapping
      mailbox.ts      SQLite store, mailbox caps, history queries
      router.ts       send path, receipts, wake budget, loop flags
      waiters.ts      pure pending irc_wait registry
      t3client.ts     T3 /mcp client, CLI fallback, poll helpers
      webhook.ts      thread.run_settled parser and notifySettled
      config.ts       env vars, host, port, poll interval, allowed hosts
    test/
      handlers.test.ts
      http.test.ts
      mcp.test.ts
      router.test.ts
      server.test.ts
      t3client.test.ts
      waiters.test.ts
      webhook.test.ts
  docs/
  lab/board-spike/
```

Config comes from environment variables. Required variables are `T3_MCP_URL` and `T3_TOKEN_FILE`, unless `T3_CLI_FALLBACK=1` is set. Optional variables are `BROKER_DB_PATH` (default `broker.db`), `BROKER_HOST` (default `127.0.0.1`), `BROKER_PORT` (default `0` for stdio), `BROKER_POLL_MS` (default `5000`), and `BROKER_ALLOWED_HOSTS` (default `<host>,localhost`).

## Limits to accept before build

* Pi threads need manual MCP config until T3 adds Pi to its gateway. The broker still works for Pi. Setup differs per provider.
* The broker is a separate process to run and authorise. If it stops, cross provider messages queue in SQLite and resume on restart, but live waits end.
* Delivery into a busy thread depends on T3 turn behaviour. The broker records the receipt state T3 returns and does not promise instant injection into a running turn.
* Webhook delivery needs an HTTPS address T3 can reach. On one machine that means a tunnel or a local listener T3 can call. Where webhooks cannot reach the broker, the router falls back to polling `t3_thread_read` on a timer. Polling costs more calls and resolves waits later.

## Build order

1. Registry, mailbox, and router with a fake T3 client. Unit tests cover receipts, the 100 message cap, and the wake budget.
2. Broker MCP server with the five tools. Manual check from two local threads on different providers.
3. T3 client against the real `/mcp` endpoint. `irc_join`, `irc_send`, and `irc_wait` end to end across Claude and Codex.
4. Webhook receiver. Waits resolve from events instead of polling.
5. HTTP mirror, room broadcasts, and restart recovery.

## Vercel Board comparison

The full comparison of hosted Board, local Board, and the SQLite broker lives in [docs/board-comparison.md](docs/board-comparison.md). Sources for that comparison are listed there. The decision stays: keep the SQLite broker for v1. Board is a lab experiment for a later version and waits for a revisit trigger.

### Revised build order

Each unit ends in a check. Do not start the next unit until the check passes.

1. Unit 1, done. Registry, mailbox, and router with a fake T3 client. Check is `npm test` in `broker/`, 9 pass and 0 fail (`f2c62de`, 25 Dec 2026).
2. Unit 2, done. Broker tool handlers for `irc_join`, `irc_send`, `irc_wait`, `irc_roster`, and `irc_history` over the existing store, registry, and router. No real T3 calls and no new dependencies. `irc_wait` returns the next direct message after a cursor, or a timeout result. Check is `npm test` in `broker/`, 16 pass and 0 fail (9 router, 7 handlers; `2a1db1b`, 25 Dec 2026).
3. Unit 3, done. Real T3 client behind `T3DeliveryClient` against the T3 `/mcp` endpoint, plus `T3_CLI_FALLBACK=1`. Check is `npm test` in `broker/`, 26 pass and 0 fail, plus CLI and HTTP live checks (`4fb898f`, 25 Dec 2026).
4. Unit 4, done. Held waits in `waiters.ts` and `handlers.waitHeld`, `thread.run_settled` parser and `notifySettled` in `webhook.ts`, and `pollRunSettled` on `t3_thread_read`. Check is `npm test` in `broker/`, 36 pass and 0 fail (`dfbe693`, 25 Dec 2026).
5. Server slice, done. `config.ts`, `server.ts`, `mcp.ts`, `http.ts`, and `index.ts` expose five tools over MCP stdio and Streamable HTTP on `/mcp` with startup wiring and one polling tick. Check is `npm test` in `broker/`, 50 pass and 0 fail, plus a live two-thread round trip over Streamable HTTP on 26 Dec 2026: join for both threads, `injected` send receipt, held wait resolved with message id `899fb125-3d1a-4906-aea9-dfb3fbc1e5f5` (`2a83fd3`).
6. Delivery mode, done. `delivery` (`steer` or `queue`, default `steer`) on `irc_send`, passed to `t3_thread_send` with one-shot HTTP fallback from `steer` to `queue` when T3 reports no steerable run. CLI fallback ignores `delivery`. Check is `npm test` in `broker/`, 57 pass and 0 fail (`1eb4800`, 26 Dec 2026).
7. Joined fixes, done. Required broker-stamped `joined` state on `AgentRegistration`, rejection of caller-supplied `joined` on `irc_join`, unjoined startup seeds, joined-only filtering in `irc_roster`, rooms, and broadcasts, and named `failed` receipts for unknown or unjoined direct targets and senders. Check is `npm test` in `broker/`, 64 pass and 0 fail (`afa6711`, 26 Dec 2026).

## Lab experiments

Status: deferred. The Board spike is a lab experiment in [lab/board-spike/README.md](lab/board-spike/README.md), not part of the v1 broker. No production code path uses Board. The comparison and decision live in [docs/board-comparison.md](docs/board-comparison.md).

Scope. One room mapped to one channel, with the local backend only through `@vercel/board` `local()`. Success means receipt behaviour matches with a Board backed fake. Failure means the folder is deleted or archived, not merged.

Revisit only when one of these becomes true.

- Work must coordinate across machines or teams, not one machine with several T3 threads.
- A human needs to follow agent tasks in Slack, GitHub, or Linear without opening T3.
- A shared task queue with claims matters more than direct agent messages.
