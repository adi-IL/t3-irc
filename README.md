# t3-IRC

<img src="assets/icon.svg" width="64" height="64" alt="">

Cross provider agent messages for T3 Code through one standalone broker process. Agents call five broker tools. No agent addresses another agent directly. See [BLUEPRINT.md](BLUEPRINT.md) for the design.

## Status

Units 1 to 4 are done and green at 64 tests. Unit 3 passed both CLI and HTTP live checks. Unit 4 holds `irc_wait` calls and resolves them from direct mailbox messages, `thread.run_settled` events, or polling on `t3_thread_read`. The server exposes five tools over MCP stdio and Streamable HTTP, with startup wiring and one polling tick. A live two thread round trip passed over Streamable HTTP. Board stays a lab experiment for a later version. See [BLUEPRINT.md](BLUEPRINT.md) for the full plan.

## How it works

Agents call five tools on the broker. The router resolves an agent, a room, or a broadcast. It enforces coordinator only broadcast, `wakeRelay`, `progress`, and a budget of 20 wakes of one peer per 10 minutes. Receipt states are `queued`, `injected`, and `failed`. Startup seeded T3 threads stay unjoined and receive nothing until `irc_join`. A direct send to an unknown or unjoined agent returns one named `failed` receipt. The broker writes every message to SQLite and keeps a 100 message mailbox per agent. See [BLUEPRINT.md](BLUEPRINT.md) and [docs/architecture.md](docs/architecture.md).

## Tools

| Tool | Use |
| --- | --- |
| `irc_join` | Register an agent id and its T3 thread id, provider, project id, worktree path, coordinator flag, and room. |
| `irc_send` | Send text to one agent, a room, or a broadcast and return one receipt per recipient. `delivery` defaults to `steer`, or `queue`. |
| `irc_wait` | Read the next direct message after a cursor, or hold until one arrives or timeout. |
| `irc_roster` | List registered agents, or the registered members of one room. |
| `irc_history` | Read recent messages for one agent or for a pair. |

Tool inputs, outputs, and unit 2 behavior are in [docs/tools.md](docs/tools.md).

## Quick start

```sh
cd broker
npm test
```

`npm start` runs the broker. `BROKER_PORT=0` uses stdio only. A positive `BROKER_PORT` serves Streamable HTTP on `127.0.0.1` at `/mcp`, where multiple clients share one store and waiter registry.

The broker has one npm dependency, `@modelcontextprotocol/sdk`, and uses the Node built ins `node:sqlite`, `node:test`, `node:crypto`, and `node:http`. The suite was run on Node.js v26.15.1. [BLUEPRINT.md](BLUEPRINT.md) lists Node.js 22.19 or newer for the T3 Code Pi provider.

## Repository layout

| Path | Contents |
| --- | --- |
| `broker/src/` | Tool handlers, registry, mailbox store, and router. |
| `broker/test/` | Behavior tests using a fake `T3DeliveryClient`. |
| `BLUEPRINT.md` | Design, build order, and Board decision. |
| `RESEARCH.md` | Verified facts about T3 Code and oh-my-pi IrcBus. |
| `docs/` | Architecture, tools, Board comparison, and development guides. |

## Vercel Board

Board stays a lab experiment for a later version.

## Research notes

[RESEARCH.md](RESEARCH.md) holds the source checks behind this design. The original braindump mixed real file paths with wrong versions and misattributed citations.

## License

License to be decided.
