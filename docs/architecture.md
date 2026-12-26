# Architecture

Cross provider agent messages for T3 Code through one standalone broker process. Agents call five broker tools. The broker talks to T3 Code. No agent addresses another agent directly. Source: `BLUEPRINT.md`.

## Parts and boundaries

### Agent threads

Each provider session runs as a T3 Code thread. The thread connects to the broker and calls `irc_join`, `irc_send`, `irc_wait`, `irc_roster`, and `irc_history`. Threads do not hold T3 credentials for the broker path. The broker reads the OAuth token from `T3_TOKEN_FILE`. Source: `BLUEPRINT.md` and `broker/src/t3client.ts`.

Pi threads need manual MCP config until T3 Code adds Pi to its MCP gateway. Claude, Codex, OpenCode, Grok Build, GitHub Copilot, Antigravity, Kiro, fx, and ACP agents receive shared MCP servers from T3 Code. Source: `BLUEPRINT.md` and `RESEARCH.md`, which cites `docs/user/tools.md` in `pingdotgg/t3code`.

### Broker modules

The broker is one Node.js or Bun process. The built modules are in `broker/src/`.

| Module | Job | Status |
| --- | --- | --- |
| `handlers.ts` | Five tool handlers over the store, registry, and router, plus `waitHeld`. | Units 2 and 4, done. |
| `registry.ts` | In-memory map of broker agent id to T3 thread id, provider, project id, worktree path, coordinator flag, `joined` flag, and optional room. | Unit 1 and joined fixes, done. |
| `mailbox.ts` | SQLite store with message types, receipt types, a 100 message mailbox cap per agent, full history, and receipt history. | Unit 1, done. |
| `router.ts` | Resolves recipients, applies loop flags, enforces the wake budget, writes the mailbox, calls `T3DeliveryClient`, notifies waiters, and records receipts. | Units 1 and 4, done. |
| `waiters.ts` | Pure waiter registry with register, resolve by agent, and timeout cleanup. | Unit 4, done. |
| `mcp.ts` | MCP stdio server with the five tools, JSON text results, and `isError` errors. | Server slice, done. |
| `http.ts` | Streamable HTTP transport on `/mcp` with one MCP session per client sharing the broker store and waiters. | Server slice, done. |
| `t3client.ts` | Bearer-token client for the T3 `/mcp` endpoint (`t3_thread_send`, `t3_thread_read`, `t3_thread_list`), `t3 thread` CLI fallback, join verification, roster refresh helper, `pollSettledThread`, and `pollRunSettled`. Poll helpers return `false` in CLI fallback. | Units 3 and 4, done. |
| `webhook.ts` | Pure `thread.run_settled` parser and `notifySettled` tick. No HTTP receiver yet. | Unit 4, done. |
| `config.ts` | Environment parsing for `BROKER_DB_PATH`, `BROKER_HOST`, `BROKER_PORT`, `BROKER_POLL_MS`, `BROKER_ALLOWED_HOSTS`, and T3 env passthrough. | Server slice, done. |
| `server.ts` | `buildBroker` wiring and the shared polling tick. | Server slice, done. |
| `index.ts` | Process entry, config load, stdio or Streamable HTTP start, polling start, and SIGINT/SIGTERM shutdown. | Server slice, done. |

The `T3DeliveryClient` interface in `router.ts` has one method, `sendToThread(threadId, body, mode?)`. `t3client.ts` implements it with JSON-RPC `tools/call` over HTTPS using `T3_MCP_URL` and a bearer token from `T3_TOKEN_FILE`, or with `t3 thread send` when `T3_CLI_FALLBACK=1`. Tests inject a fake fetch, fake CLI runner, or fake `T3DeliveryClient`, so no live T3 call happens in the suite.

Joined state. `AgentRegistration.joined` in `registry.ts` is required. `handlers.join` stamps `joined: true` after `T3Client.verify`, and `mcp.ts` rejects a caller-supplied `joined`. `refreshRegistryFromT3` seeds live threads with `joined: existing?.joined ?? false`, so new seeds stay unjoined and refresh preserves joined agents. `Registry.listJoined` and `lookupRoom` return joined agents only, and `handlers.roster` uses those views while `Registry.list` stays for refresh matching. `Router.send` gates broadcast and room recipients on joined state and rejects an unknown or unjoined sender as `Unknown sender`. A direct send to an unknown or unjoined target returns one named `failed` receipt before any mailbox write, T3 call, or wake budget spend. Source: `broker/src/registry.ts`, `broker/src/handlers.ts`, `broker/src/t3client.ts`, `broker/src/router.ts`, `broker/src/mcp.ts`.

Delivery mode. `SendInput.delivery` in `router.ts` is `"steer"` or `"queue"`, with `"steer"` as the default. Direct, room, and broadcast sends all pass the resolved mode to `T3DeliveryClient.sendToThread`. `t3client.ts` sends that mode to `t3_thread_send` and falls back once from `steer` to `queue` when T3 reports no steerable run. `progress` and `wakeRelay` stay local and never call T3. CLI fallback sends with no mode flag. Source: `broker/src/router.ts`, `broker/src/t3client.ts`, `broker/src/mcp.ts`.

`index.ts` starts stdio when `BROKER_PORT` is 0 and Streamable HTTP when it is positive. `http.ts` serves `/mcp` on `BROKER_HOST`, default `127.0.0.1`, with `allowedHosts` DNS rebinding protection. Each HTTP session gets its own MCP `Server` connected through `StreamableHTTPServerTransport`, all sharing the one broker's store, registry, and waiters. `index.ts` also calls `startPolling` from `server.ts`. Each poll tick checks agents with pending waiters using `pollSettledThread`, which reuses `SETTLED_STATUSES` from `t3client.ts` with no runId filter, then calls `notifySettled`. Wait timeouts stay in `handlers.waitHeld`. Source: `broker/src/http.ts`, `broker/src/server.ts`, `broker/src/index.ts`, `broker/src/t3client.ts`.

### T3 Code server

T3 Code owns one thread per provider session and exposes the orchestrator `/mcp` endpoint with scoped OAuth credentials. Source: `BLUEPRINT.md` and `RESEARCH.md`, which cites `docs/user/outside-agents.md` in `pingdotgg/t3code`.

T3 Code exposes `t3_thread_launch`, `t3_thread_send`, `t3_thread_read`, `t3_thread_wait`, and `t3_thread_list` to outside clients; `delegate_task`, `task_status`, and `task_cancel` stay hidden. In `0.1.0`, `broker/src/t3client.ts` calls `t3_thread_send`, `t3_thread_read`, and `t3_thread_list` (`t3_thread_launch` and `t3_thread_wait` are not implemented yet). Source: `broker/src/t3client.ts`, `BLUEPRINT.md`, and `RESEARCH.md`, which cites `apps/server/src/mcp/toolkits/orchestrator/tools.ts` in `pingdotgg/t3code`.

T3 Code emits MCP Events over HTTPS webhooks. Leases run up to 1 hour and memory holds up to 1,000 buffered milestones. Source: `BLUEPRINT.md` and `RESEARCH.md`, which cites `docs/user/outside-agents.md`.

## One Claude to Codex send

Source: `BLUEPRINT.md` message flow and `broker/src/router.ts`.

1. The Claude thread calls `irc_send` with `from`, a target of `{ kind: "agent", id: "codex-agent" }`, and `text`.
2. `handlers.ts` calls `Router.send`. The router resolves the registered Codex agent and checks the sender, broadcast permission, and wake budget.
3. `MailboxStore.append` writes the message to the `messages` history table, inserts the recipient mailbox entry, drops the oldest entries past `MAILBOX_CAP` of 100, and writes a `queued` receipt in the `receipts` table.
4. The router calls `T3DeliveryClient.sendToThread` with the Codex `threadId` and the body prefixed by the sender name. Unit 3 implements this call with `t3_thread_send` against the T3 `/mcp` endpoint.
5. On success the router records `injected` in `receipts` and returns an `injected` receipt. On rejection it records `failed` with the error text and returns a `failed` receipt.
6. The Codex thread reads the note and calls `irc_send` back to the Claude agent. `Router.send` notifies the waiter registry after appending that direct message, so `waitHeld` resolves with the reply text and cursor. When a settled event arrives instead, `notifySettled` checks the Claude mailbox and resolves the waiter from it.

A room target resolves to every joined member of that room except the sender. A broadcast resolves to every joined agent except the sender and requires `coordinator: true`. Source: `broker/src/router.ts`.

## Loop flags and wake budget

`SendInput` in `router.ts` carries `broadcast`, `wakeRelay`, `progress`, and optional `delivery` (`"steer"` or `"queue"`, default `"steer"`). Source: `broker/src/router.ts`, `BLUEPRINT.md`, and `RESEARCH.md`, which cites `irc-types.ts` and `bus.ts` in `can1357/oh-my-pi`.

| Rule | Behavior in code |
| --- | --- |
| `broadcast` | Refused when `sender.coordinator` is false. Returns one `failed` receipt per recipient with no mailbox write and no T3 call. |
| `wakeRelay` | `shouldWake` is false. The message lands in the mailbox with a `queued` receipt and no `sendToThread` call. |
| `progress` | `shouldWake` is false. `isDirectMessage` in `mailbox.ts` excludes `progress` messages from `getMailbox(..., { directOnly: true })` and from `irc_history` with `directOnly: true`, so a progress note does not settle a wait. |
| Wake budget | `WakeBudget` allows at most 20 wakes of one peer per sender in a 10 minute window. The 21st wake returns `failed` with a budget error and no T3 call. `RouterDeps.now` injects the clock for tests. |

## Receipt states

`ReceiptState` in `mailbox.ts` is a union of `queued`, `injected`, and `failed`. `IrcReceipt` holds `to`, `state`, and optional `error`.

`MailboxStore.append` writes `queued` in the `receipts` table. `MailboxStore.recordReceipt` appends `injected` or `failed` with a timestamp and optional error text. `MailboxStore.getReceiptHistory(messageId)` returns the ordered `ReceiptEvent` sequence for one message. Source: `broker/src/mailbox.ts`.

## T3 limits that shape the broker

Source: `RESEARCH.md` and `BLUEPRINT.md`.

| Limit | Effect on v1 |
| --- | --- |
| T3 Code has no shipped plugin API. PR 40222 stays open and unmergeable. | The broker runs as a standalone process and uses MCP and `/mcp`, not a plugin API. |
| Pi requires 0.84.3 or newer and Node.js 22.19 or newer. | Pi setup for the broker follows those versions. |
| `delegate_task`, `task_status`, and `task_cancel` are hidden from outside clients. | The broker uses `t3_thread_launch`, `t3_thread_send`, `t3_thread_read`, `t3_thread_wait`, and `t3_thread_list`. |
| Pi does not receive auto injected global MCP servers yet. | Pi needs its own MCP config pointing at the broker. |

## What unit 3 and unit 4 add

Unit 3 built the real T3 client behind `T3DeliveryClient` with `verify` and `listThreads`, plus `refreshRegistryFromT3`. The HTTP path uses an `initialize` handshake, the `Mcp-Session-Id` header, `result.thread.threadId` for `verify`, `allProjects: true` for `listThreads`, and a full-access token for `t3_thread_send`. CLI and HTTP live checks passed. Source: `broker/src/t3client.ts`, `broker/test/t3client.test.ts`, `BLUEPRINT.md`.

Unit 4 added held waits in `waiters.ts` and `handlers.waitHeld`. `Router.send` notifies waiters after a direct append. `webhook.ts` provides two functions: `parseMilestoneEvent(raw)` accepts `thread.run_settled` with a `threadId`, and `notifySettled(threadId, deps)` resolves waiting calls from the broker mailbox. A settled event carries no reply text, so the mailbox decides the result. `T3Client.pollRunSettled(threadId, runId)` checks `t3_thread_read` `status` and `latestRunId`, while the server slice polling loop in `server.ts` calls `T3Client.pollSettledThread(threadId)` and `notifySettled` on `BROKER_POLL_MS` (default `5000` ms). Both poll helpers need HTTP reads and return `false` in CLI fallback. No HTTP webhook receiver exists yet. T3 MCP Events uses a 1000 event hub and leases up to 1 hour. On broker restart, SQLite keeps messages and receipts, pending waits end, and the in-memory registry must be populated again through `irc_join`. Source: `broker/src/waiters.ts`, `broker/src/webhook.ts`, `broker/src/t3client.ts`, `broker/src/server.ts`, `BLUEPRINT.md`, `RESEARCH.md`.

## Board lab note

Board is lab only. The broker store stays SQLite.
