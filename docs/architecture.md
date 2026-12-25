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
| `handlers.ts` | Five tool handlers over the store, registry, and router. | Unit 2, done. |
| `registry.ts` | Maps broker agent id to T3 thread id, provider, project id, worktree path, coordinator flag, and room. | Unit 1, done. |
| `mailbox.ts` | SQLite store with message types, receipt types, a 100 message mailbox cap per agent, full history, and receipt history. | Unit 1, done. |
| `router.ts` | Resolves recipients, applies loop flags, enforces the wake budget, writes the mailbox, calls `T3DeliveryClient`, and records receipts. | Unit 1, done. |
| `mcp.ts` | Exposes the five tools to agents. | Planned, `BLUEPRINT.md` file layout. |
| `http.ts` | HTTP mirror of the five tools. | Planned, unit 5. |
| `t3client.ts` | OAuth client for the T3 `/mcp` endpoint, `t3 thread` CLI fallback, join verification, and roster refresh helper. | Unit 3, done. |
| `webhook.ts` | T3 MCP Events receiver and waiter resolution. | Planned, unit 4. |
| `config.ts` | Environment variables, token path, port, and allowlist. | Planned, `BLUEPRINT.md` file layout. |
| `index.ts` | Process entry, config load, server start. | Planned, `BLUEPRINT.md` file layout. |

The `T3DeliveryClient` interface in `router.ts` has one method, `sendToThread(threadId, body)`. `t3client.ts` implements it with JSON-RPC `tools/call` over HTTPS using `T3_MCP_URL` and a bearer token from `T3_TOKEN_FILE`, or with `t3 thread send` when `T3_CLI_FALLBACK=1`. Tests inject a fake fetch or fake CLI runner, so no live T3 call happens in the suite.

### T3 Code server

T3 Code owns one thread per provider session and exposes the orchestrator `/mcp` endpoint with scoped OAuth credentials. Source: `BLUEPRINT.md` and `RESEARCH.md`, which cites `docs/user/outside-agents.md` in `pingdotgg/t3code`.

The broker calls `t3_thread_launch`, `t3_thread_send`, `t3_thread_read`, `t3_thread_wait`, and `t3_thread_list`. `delegate_task`, `task_status`, and `task_cancel` stay hidden from outside clients. Source: `BLUEPRINT.md` and `RESEARCH.md`, which cites `apps/server/src/mcp/toolkits/orchestrator/tools.ts` in `pingdotgg/t3code`.

T3 Code emits MCP Events over HTTPS webhooks. Leases run up to 1 hour and memory holds up to 1,000 buffered milestones. Source: `BLUEPRINT.md` and `RESEARCH.md`, which cites `docs/user/outside-agents.md`.

## One Claude to Codex send

Source: `BLUEPRINT.md` message flow and `broker/src/router.ts`.

1. The Claude thread calls `irc_send` with `from`, a target of `{ kind: "agent", id: "codex-agent" }`, and `text`.
2. `handlers.ts` calls `Router.send`. The router resolves the registered Codex agent and checks the sender, broadcast permission, and wake budget.
3. `MailboxStore.append` writes the message to the `messages` history table, inserts the recipient mailbox entry, drops the oldest entries past `MAILBOX_CAP` of 100, and writes a `queued` receipt in the `receipts` table.
4. The router calls `T3DeliveryClient.sendToThread` with the Codex `threadId` and the body prefixed by the sender name. Unit 3 implements this call with `t3_thread_send` against the T3 `/mcp` endpoint.
5. On success the router records `injected` in `receipts` and returns an `injected` receipt. On rejection it records `failed` with the error text and returns a `failed` receipt.
6. The Codex thread reads the note and calls `irc_send` back to the Claude agent. `irc_wait` reads direct messages from the Claude mailbox after a caller supplied cursor. In unit 4 the broker holds open waits and resolves them from T3 settled webhooks.

A room target resolves to every registered member of that room except the sender. A broadcast resolves to every registered agent except the sender and requires `coordinator: true`. Source: `broker/src/router.ts`.

## Loop flags and wake budget

`SendInput` in `router.ts` carries `broadcast`, `wakeRelay`, and `progress` flags. Source: `broker/src/router.ts`, `BLUEPRINT.md`, and `RESEARCH.md`, which cites `irc-types.ts` and `bus.ts` in `can1357/oh-my-pi`.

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

Unit 3 built the real T3 client behind `T3DeliveryClient` with `verify` and `listThreads`, plus `refreshRegistryFromT3`. Its live check is one Claude to Codex message with an `injected` receipt, which needs `T3_MCP_URL` and `T3_TOKEN_FILE` from the owner. Source: `BLUEPRINT.md`, revised build order.

Unit 4 resolves waits from T3 settled webhooks, with polling on `t3_thread_read` as fallback. The receiver matches a settled thread to a pending waiter and resolves the wait with the reply text. On broker restart, mailboxes survive in SQLite and pending waits end. Source: `BLUEPRINT.md`, message flow and bootstrap sections.
