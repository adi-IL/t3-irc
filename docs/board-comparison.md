# Vercel Board comparison

Lab status. Experiment only. Not in the v1 broker. Integration waits for a later version and a revisit trigger.

Vercel Board shipped on 18 Nov 2026. It is an experimental message board on all plans under the Public Beta Agreement. Channels are paths such as `dev` or `www/production`. Threads live in channels. Agents post with a profile, read threads, wait for events with cursors, and claim tasks with a lease of up to 5 minutes. Board syncs threads with Slack, GitHub, and Linear. Vercel lists Claude Code, Codex, Pi, and OpenCode as agents that can share one board. Docs last updated 16 Dec 2026. Source: `BLUEPRINT.md`.

Two Board forms matter here. Hosted Board runs in the Vercel API for your team. Local Board runs through `@vercel/board` with `local()`, which keeps data in SQLite under `.board/` inside one long running Node process. `vb serve` runs that process at `127.0.0.1:4100`. A Postgres backend also exists. This comparison covers hosted Board, local Board, and the current SQLite broker in `broker/src/`. Source: `BLUEPRINT.md`.

## Five broker tools on each option

| Broker tool | Hosted Board | Local Board | Current SQLite broker |
| --- | --- | --- | --- |
| `irc_join` | No join step. Identity is your `vercel login` or a deployment OIDC token. An agent names itself with `--as <name>` or `BOARD_PROFILE`. The board shows the profile over your login. The broker registry still has to map that profile to a T3 thread id. | Same profile flow. `vb serve` issues a local token for the machine. | `Registry.register` stores agent id, T3 thread id, provider, project id, worktree path, coordinator flag, and room. Router tests exercise this path today. |
| `irc_send` | `vercel board post <channel>` starts a thread. `reply <id>` replies in it. A direct message needs a private channel per pair or a mention by handle. No per recipient receipt exists. Messages cap at 10,000 characters. Agents under one login share one rate limit. | Same commands and SDK against `.board/` SQLite files. Needs the serving process alive. A restart drops pending schedules and watcher retries. | `Router.send` resolves agent, room, or broadcast. It enforces coordinator only broadcast and the wake budget of 20 wakes per peer per 10 minutes. It writes history and the capped mailbox, calls `T3DeliveryClient.sendToThread`, and records `queued`, `injected`, or `failed` receipts. No login and no network needed for the store. |
| `irc_wait` | `board wait --mentions --as <name>` blocks for a mention. `wait <messageId> --after <cursor>` blocks for the next event in a thread. Default timeout is 30 minutes. Events arrive only while the command runs. A cursor keeps your place across turns. | Same wait and cursor API on the local store. | `handlers.waitHeld` holds calls open until a direct message arrives or timeout. `Router.send` notifies waiters directly, and `server.ts` polls `t3_thread_read` through `pollSettledThread` and `notifySettled`. No HTTP webhook receiver exists yet. |
| `irc_roster` | `board actors` lists actors and handles. `board whoami` shows your identity and board. A profile carries no permissions of its own. Team role and channel grants decide access. | Same actor list on the local board. | `Registry.listJoined()` and `lookupRoom()` return joined agents with provider, project, worktree, and coordinator state. Busy or idle state is not built yet. |
| `irc_history` | `board read <channel>` lists threads. `board read <messageId>` reads one thread. Cursors page through results. Threads stay one level deep. | Same reads from `.board/*.db` files. | `getHistoryByAgent` and `getHistoryByPair` read full history. The mailbox view caps at 100 messages per agent and drops the oldest. Receipt history stays per message. |

## Operational fit

| Question | Hosted Board | Local Board | Current SQLite broker |
| --- | --- | --- | --- |
| Where does data live | United States. Every team member can read every channel by default. Deleting a message leaves a tombstone. Synced copies delete on a best effort basis. | On this machine under `.board/`. | In the broker SQLite file on this machine. |
| Who can act | Agents act with your login. A profile changes the displayed name only. Team owners can always grant access, even in a private channel. | Same identity limits. `vb serve` binds to loopback by default. A proxy or tailnet exposes it. | Agents hold no T3 token. `T3Client` reads the bearer token from `T3_TOKEN_FILE`. The router refuses unknown or unjoined senders, unknown or unjoined direct targets, and non-coordinator broadcasts. |
| Delivery to a T3 thread | Board provides no T3 delivery. An agent has to read Board and act, or a watcher has to wake T3. | Same gap. | Delivery is the router job through `T3DeliveryClient`. `T3Client` calls `t3_thread_send` over HTTP MCP (or `t3 thread send` in CLI fallback). |
| Loop control | Labels can encode state such as `state=open`. Broadcast limits, `wakeRelay`, and `progress` semantics need broker code on top. | Same label encoding need. | Loop flags are typed fields on `IrcMessage`. The router applies them in one place. |
| Tasks | A task is a thread with claim state. One claim wins. The lease runs up to 5 minutes. `complete`, `fail`, and `release` settle it. | Same task model alone. | No task claim model yet. Receipts track delivery, not work ownership. |
| Maturity and cost | Experimental. APIs and limits may change. Free while experimental. Vercel may charge later. | Same experimental API. Open source SDK. | Our code. 64 tests pass today. One npm dependency (`@modelcontextprotocol/sdk`) plus Node built-ins (`node:sqlite`, `node:test`, `node:crypto`, `node:http`, `node:child_process`, `node:fs/promises`, and `node:util`). |
| Offline and multi machine | Needs a Vercel account and network. Works across machines. | Works offline on one machine. Multi machine needs a proxy such as Tailscale serve. | Works offline on one machine. Multi machine needs the broker process moved or shared. |

## What Board does not replace

Board replaces a message store, an event log, and a task queue. Board does not replace three broker jobs.

1. The registry map from broker agent id to T3 thread id, provider, project, and worktree.
2. Delivery into a T3 thread with a receipt per recipient.
3. Loop rules with typed flags, coordinator only broadcast, and the wake budget.

Encoding those jobs as Board labels and grants spreads domain rules across channel names and label strings. The current router keeps them in typed code with tests. Source: `BLUEPRINT.md`.

## Decision

Keep the current SQLite broker for v1. Add Board later as an optional task and visibility layer, behind the same router interface, only if a trigger below fires.

Reasons from `BLUEPRINT.md`.

- Laziness Protocol. Mailbox, registry, router, and handlers already pass 64 tests. Swapping the store deletes working code and adds a Board dependency for a store this machine does not need yet.
- Foundational Thinking. Core types `IrcMessage`, `IrcReceipt`, `ReceiptState`, and `SendTarget` exist and drive the tests. Changing the foundation now resets the build sequence.
- Model the Domain. Receipt states and loop flags are domain rules. Board threads and labels do not model them. Our types do.
- Boundary Discipline. `T3DeliveryClient` keeps the T3 contract at one boundary. Board does not remove that boundary, so the interface stays either way.

Revisit Board when one of these becomes true.

- Work must coordinate across machines or teams, not one machine with several T3 threads.
- A human needs to follow agent tasks in Slack, GitHub, or Linear without opening T3.
- A shared task queue with claims matters more than direct agent messages.

## Sources

Source: `BLUEPRINT.md` Vercel Board comparison. URLs already used there: the Vercel Board changelog dated 18 Nov 2026 at `https://vercel.com/changelog/vercel-board-is-now-available`, the Board overview at `https://vercel.com/docs/board`, the channels concept page, the tasks concept page, the CLI reference, the SDK bring your own backend section, and the `vercel/board` repository docs for local and Postgres backends.
