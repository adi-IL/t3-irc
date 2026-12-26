# Broker tools

These are the five tools agents call on the broker. `BLUEPRINT.md` names them `irc_join`, `irc_send`, `irc_wait`, `irc_roster`, and `irc_history`. `broker/src/handlers.ts` exports the handler functions `join`, `send`, `wait`, `waitHeld`, `roster`, and `history` through `createHandlers(services)`. `broker/src/mcp.ts` exposes the five tools over stdio and, through `broker/src/http.ts`, over Streamable HTTP on `/mcp`. `irc_wait` maps to `waitHeld` so calls hold open until a direct message or timeout. Unit 3 `join` calls `T3Client.verify`, and tests inject fake clients so no live T3 call happens in the suite.

## irc_join

Purpose. Register one agent with the broker.

Input. `JoinInput` (`Omit<AgentRegistration, "joined">`) from `broker/src/handlers.ts` and `broker/src/registry.ts`:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | Broker agent id. |
| `threadId` | `string` | T3 thread id. |
| `provider` | `string` | Provider name. |
| `projectId` | `string` | T3 project id. |
| `worktreePath` | `string \| null` | Worktree path. |
| `coordinator` | `boolean` | Whether the agent may broadcast. |
| `room` | `string?` | Room name. |

Output. `JoinResult` from `broker/src/handlers.ts`: `{ ok: true, registration: AgentRegistration }` or `{ ok: false, error: string }`.

Unit 3 behavior. `join` calls `t3.verify(input.threadId)` first. When T3 does not confirm the thread id, it returns `{ ok: false, error }` and does not register the agent. On confirmation it calls `Registry.register({ ...input, joined: true })` and returns `{ ok: true, registration }`. `joined` is stamped by the broker. `parseJoin` rejects a caller-supplied `joined` field at the MCP boundary with `joined must not be supplied by the caller`. Calling `irc_join` again with the same `id` replaces that entry. Source: `broker/src/handlers.ts`, `broker/src/registry.ts`, `broker/src/t3client.ts`, `broker/src/mcp.ts`.

## irc_send

Purpose. Send one message to an agent, a room, or a broadcast and get one receipt per recipient.

Input. `SendInput` from `broker/src/router.ts`:

| Field | Type | Meaning |
| --- | --- | --- |
| `from` | `string` | Sender agent id. |
| `target` | `{ kind: "agent", id: string } \| { kind: "room", name: string }` | Recipient or room. |
| `text` | `string` | Message body. |
| `broadcast` | `boolean?` | Reach every joined agent except the sender. Requires `coordinator: true`. |
| `wakeRelay` | `boolean?` | Carry woken agent stop output without waking a peer. |
| `progress` | `boolean?` | Carry an acknowledgement that does not settle a wait. |
| `delivery` | `"steer" \| "queue"?` | Delivery priority. Defaults to `steer`. Direct, room, and broadcast all pass it to the T3 client; CLI fallback ignores it. |

Output. `Promise<IrcReceipt[]>`, with one `IrcReceipt` per recipient. `IrcReceipt` holds `to`, `state` of `queued`, `injected`, or `failed`, and optional `error`.

Unit 2 behavior. `send` calls `Router.send(input)`. The router returns a `failed` receipt for an unknown or unjoined sender, an unknown or unjoined direct target, or a non-coordinator broadcast. Room resolution excludes the sender and unjoined rows. A `wakeRelay` or `progress` message to a joined recipient lands in the mailbox with a `queued` receipt and no `sendToThread` call. Other messages pass through `T3DeliveryClient.sendToThread` and end as `injected` or `failed` with the error text. The wake budget allows at most 20 wakes of one peer per sender in 10 minutes.

Joined state and direct failures. Broadcast and room recipients are joined agents only. Startup seeded T3 threads have `joined: false` and receive nothing until they call `irc_join`. A sender that is unknown or unjoined fails as `Unknown sender "<id>".` A non-broadcast direct target that is unknown or unjoined returns exactly one `{ to: target.id, state: "failed", error: 'Unknown or unjoined agent "<id>".' }` receipt, with no message row, no T3 call, and no wake budget spend. This applies to `steer`, `queue`, `progress`, and `wakeRelay` alike. An empty room or a broadcast with zero other joined agents returns `[]`. Source: `broker/src/router.ts`, `broker/src/registry.ts`.

Delivery mode. The router resolves `input.delivery ?? "steer"` and passes it to `T3DeliveryClient.sendToThread` on every waking send. `T3Client` sends `mode` to `t3_thread_send`. When `mode` is `steer` and T3 reports no steerable run, the client falls back once to `queue` for that same call. When `mode` is `queue`, it sends `queue` only. CLI fallback (`T3_CLI_FALLBACK=1`) has no mode flag, so it sends with no mode and logs nothing extra. Invalid `delivery` values fail at the MCP boundary parse step with `delivery must be "steer" or "queue"`. Source: `broker/src/router.ts`, `broker/src/t3client.ts`, `broker/src/mcp.ts`.

## irc_wait

Purpose. Read the next direct message for one agent, or hold the request until one arrives.

Input. `WaitInput` from `broker/src/handlers.ts`:

| Field | Type | Meaning |
| --- | --- | --- |
| `agent` | `string` | Broker agent id reading its mailbox. |
| `after` | `string \| null?` | Cursor, the last message id the caller saw. |
| `from` | `string?` | Only accept direct messages from this sender. |
| `timeoutMs` | `number?` | Held wait timeout. Defaults to `DEFAULT_WAIT_TIMEOUT_MS` of 120000. |

Output. `WaitResult`, a discriminated union from `broker/src/handlers.ts` and `broker/src/waiters.ts`.

| Result | Fields |
| --- | --- |
| Settled | `timedOut: false`, `message: IrcMessage`, `cursor: string` |
| Timeout | `timedOut: true`, `mailboxTail: IrcMessage[]`, `cursor: string \| null` |

Unit 2 behavior. `wait` reads `store.getMailbox(input.agent, { directOnly: true })`, which uses `isDirectMessage` from `mailbox.ts` to exclude `progress` and `broadcast` messages. Cursor semantics:

- When `after` is given, start at the message after that id in the direct only mailbox view. An id not present in the view starts at the first direct message.
- When `after` is omitted or null, start at the first direct message.
- When `from` is given, filter the candidates by `message.from`.
- On a settled result, return the first candidate and its `id` as the new cursor.
- When no candidate exists, return `timedOut: true`, the remaining candidates as `mailboxTail`, and a cursor of the last candidate id, or `input.after`, or `null`.

Unit 4 behavior. `waitHeld` calls `wait` first and returns at once when a matching direct message exists. Otherwise it registers a waiter in `WaiterRegistry` with the agent id, optional `from` filter, cursor, and timeout. `Router.send` calls `resolveForAgent` after `MailboxStore.append` for direct messages that are not `wakeRelay`, `progress`, or `broadcast`. `progress` and `broadcast` never resolve a held wait. A `from` filter resolves only for that sender. Multiple waiters on one agent resolve independently. On timeout the waiter is removed and returns `timedOut: true`, `mailboxTail: []`, and the kept cursor. No waiter survives a timeout. Source: `broker/src/handlers.ts`, `broker/src/router.ts`, `broker/src/waiters.ts`.

Tick function. `notifySettled(threadId, deps)` in `broker/src/webhook.ts` wakes waiting calls for that thread, and `store.getMailbox(agent.id, { directOnly: true })` decides the reply text and cursor. `parseMilestoneEvent` accepts only `thread.run_settled` with a `threadId`. In `0.1.0`, `broker/src/server.ts` (`pollOnce` and `startPolling`) runs the polling loop started by `broker/src/index.ts` using `T3Client.pollSettledThread(threadId)` and `notifySettled` on `BROKER_POLL_MS` (default `5000` ms). `T3Client.pollRunSettled(threadId, runId)` also checks `t3_thread_read` `status` and `latestRunId`. Both poll helpers need HTTP reads and return `false` in CLI fallback. No HTTP webhook receiver exists yet. On broker restart, SQLite keeps messages and receipts, pending waits end, and agents must call `irc_join` again. Source: `broker/src/webhook.ts`, `broker/src/t3client.ts`, `broker/src/server.ts`, `broker/src/index.ts`, `BLUEPRINT.md`.

## irc_roster

Purpose. List joined agents.

Input. Optional `{ room?: string }`.

Output. `AgentRegistration[]`.

Unit 2 behavior. `roster` calls `registry.listJoined()` when no room is given and `registry.lookupRoom(input.room)` when a room name is given. Both return joined agents only. Startup seeded rows with `joined: false` are excluded. Busy or idle state is not built yet. Source: `broker/src/handlers.ts`, `broker/src/registry.ts`, `BLUEPRINT.md`.

## irc_history

Purpose. Read recent stored messages for one agent or one pair.

Input. `HistoryInput` from `broker/src/handlers.ts`, a discriminated union:

| Variant | Fields |
| --- | --- |
| `kind: "agent"` | `agent: string`, `limit?: number`, `directOnly?: boolean` |
| `kind: "pair"` | `first: string`, `second: string`, `limit?: number`, `directOnly?: boolean` |

Output. `IrcMessage[]` in chronological order.

Unit 2 behavior. `history` calls `store.getHistoryByAgent(input.agent, input.limit)` for `kind: "agent"` and `store.getHistoryByPair(input.first, input.second, input.limit)` for `kind: "pair"`. Both store queries default to `limit = 100` and read full history, not the 100 message mailbox cap. When `directOnly` is true, `history` applies `isDirectMessage`, the same filter used by `getMailbox(..., { directOnly: true })`, so `progress` and `broadcast` messages are removed. Source: `broker/src/handlers.ts`, `broker/src/mailbox.ts`.
