# Development

## Run the tests

From the repo root:

```sh
cd broker
npm test
```

`npm test` runs `node --test test/*.test.ts`. The broker has zero npm dependencies and uses the Node built ins `node:sqlite`, `node:test`, and `node:crypto`. The suite was run on Node.js v26.15.1. `BLUEPRINT.md` lists Node.js 22.19 or newer for the T3 Code Pi provider.

The current check is 15 tests, 15 pass, 0 fail. `broker/test/router.test.ts` covers receipts, the 100 message mailbox cap, coordinator broadcast, loop flags, and the wake budget. `broker/test/handlers.test.ts` covers `irc_join`, `irc_send`, `irc_wait`, `irc_roster`, and `irc_history`. Both test files inject a fake `T3DeliveryClient`, so no real T3 call happens.

## Build order and checks

Source: `BLUEPRINT.md`, revised build order. Each unit ends in a check. Do not start the next unit until the check passes.

| Unit | Work | Check |
| --- | --- | --- |
| 1, done | Registry, mailbox, and router with a fake `T3DeliveryClient`. | `npm test` in `broker/`, 9 tests pass, measured 25 Dec 2026. |
| 2, done | Tool handlers for `irc_join`, `irc_send`, `irc_wait`, `irc_roster`, and `irc_history`. `irc_wait` reads the mailbox after a cursor. | `npm test` in `broker/`, 15 tests pass, measured 25 Dec 2026. |
| 3, next | Real T3 client behind `T3DeliveryClient` against the T3 `/mcp` endpoint. | One live Claude to Codex message with an `injected` receipt. |
| 4 | Waiter resolution from T3 settled webhooks, with polling on `t3_thread_read` as fallback. | A wait resolving after a reply in a fake client test, then one live cross provider exchange. |
| 5, optional spike | Map one room to one Board channel behind the router interface. | Existing receipt tests passing against a Board backed fake, plus an explicit privacy decision on hosted data. |

v1 keeps the SQLite broker. Board adoption depends on the revisit triggers in `docs/board-comparison.md`.

## Conventions from the code

One module per job. `broker/src/handlers.ts` holds the five tool handlers. `broker/src/registry.ts` holds agent registration and lookup. `broker/src/mailbox.ts` holds SQLite storage, message and receipt types, mailbox capping, and history queries. `broker/src/router.ts` holds recipient resolution, loop flags, wake budget, and the `T3DeliveryClient` boundary.

Types at boundaries. `parseMessage` and `parseReceipt` in `mailbox.ts` convert SQLite rows into `IrcMessage` and `ReceiptEvent` and reject unknown receipt states. `isDirectMessage` defines which messages settle a wait and is shared by `getMailbox` and `handlers.history`. `SendTarget`, `WaitResult`, `HistoryInput`, `ReceiptState`, and `AgentRegistration` are typed unions and interfaces at module boundaries.

Behavior tests through public handlers. Tests drive `createHandlers` and `Router.send` with a fake `T3DeliveryClient` and an in memory `MailboxStore(":memory:")`. They assert returned registrations, receipts, wait results, cursors, mailbox contents, history bodies, and fake client calls. `RouterDeps.now` injects the clock so the wake budget test covers a 10 minute window without sleeping.

Constants that match `BLUEPRINT.md` and `RESEARCH.md`: `MAILBOX_CAP = 100` in `mailbox.ts`, `WAKE_LIMIT = 20` and `WAKE_WINDOW_MS = 10 * 60_000` in `router.ts`. The `receipts` table in `mailbox.ts` records `queued` on append and `injected` or `failed` on delivery result.

## T3 Code facts to keep

Source: `RESEARCH.md` and `BLUEPRINT.md`.

- T3 Code has no shipped plugin API. PR 40222 stays open and unmergeable.
- Pi requires 0.84.3 or newer and Node.js 22.19 or newer.
- `delegate_task`, `task_status`, and `task_cancel` stay hidden from outside clients. The broker uses `t3_thread_launch`, `t3_thread_send`, `t3_thread_read`, `t3_thread_wait`, and `t3_thread_list`.
- Pi does not receive auto injected global MCP servers yet. Pi needs its own MCP config pointing at the broker.
- Coordinator only broadcast, `wakeRelay`, `progress`, and the 20 wakes per peer per 10 minutes budget live in `router.ts`. Do not spread those rules into channel names or labels.
