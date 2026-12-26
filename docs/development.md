# Development

## Run the tests

From the repo root:

```sh
cd broker
npm test
```

`npm test` runs `node --test test/*.test.ts`. The broker has one npm dependency, `@modelcontextprotocol/sdk`, and uses Node built-ins (`node:sqlite`, `node:test`, `node:crypto`, `node:http`, `node:child_process`, `node:fs/promises`, and `node:util`). The suite was run on Node.js v26.15.1. `BLUEPRINT.md` lists Node.js 22.19 or newer for the T3 Code Pi provider.

`npm start` runs `node src/index.ts`. `BROKER_PORT=0` uses stdio only; a positive port serves Streamable HTTP on `127.0.0.1` at `/mcp`.

The current check is 64 tests, 64 pass, 0 fail. Test files cover receipts, the 100 message mailbox cap, coordinator broadcast, loop flags, the wake budget, all five tool handlers, held waits, the T3 client, delivery mode and steer-to-queue fallback, joined gating and named direct failures, webhook parsing, config, server wiring, MCP stdio, and Streamable HTTP. All tests inject fake T3 clients, so no live T3 call happens in the suite.

## Build order and checks

Source: `BLUEPRINT.md`, revised build order. Each unit ends in a check. Do not start the next unit until the check passes.

| Unit | Work | Check |
| --- | --- | --- |
| 1, done | Registry, mailbox, and router with a fake `T3DeliveryClient`. | `npm test` in `broker/`, 9 tests pass (`f2c62de`, 25 Dec 2026). |
| 2, done | Tool handlers for `irc_join`, `irc_send`, `irc_wait`, `irc_roster`, and `irc_history`. `irc_wait` reads the mailbox after a cursor. | `npm test` in `broker/`, 16 tests pass (`2a1db1b`, 25 Dec 2026). |
| 3, done | Real T3 client behind `T3DeliveryClient` against the T3 `/mcp` endpoint, plus CLI fallback. | `npm test` in `broker/`, 26 tests pass, plus CLI and HTTP live checks (`4fb898f`, 25 Dec 2026). |
| 4, done | Held waits resolved from direct mailbox messages, `thread.run_settled` events, and polling on `t3_thread_read`. | `npm test` in `broker/`, 36 tests pass (`dfbe693`, 25 Dec 2026). |
| Server slice, done | Config, startup wiring, MCP stdio, Streamable HTTP on `/mcp`, and one polling tick. | `npm test` in `broker/`, 50 tests pass, plus a live two-thread round trip over Streamable HTTP (`2a83fd3`, 26 Dec 2026). |
| Delivery mode, done | `delivery` (`steer` default, `queue` option) on `irc_send` with one-shot HTTP `steer` to `queue` fallback. | `npm test` in `broker/`, 57 tests pass (`1eb4800`, 26 Dec 2026). |
| Joined fixes, done | Broker-stamped `joined` state, unjoined seeds, joined-only roster/room/broadcast, named direct failures. | `npm test` in `broker/`, 64 tests pass (`afa6711`, 26 Dec 2026). |
| Lab, deferred | Board spike in `lab/board-spike/`, markdown only. | Deferred until a revisit trigger fires. |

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
