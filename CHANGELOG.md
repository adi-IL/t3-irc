# Changelog

All notable changes to t3-IRC are recorded in this file.

## 0.1.0 (2026-12-26)

First public release of the standalone t3-IRC broker.

### Added

- Unit 1 (9 tests): SQLite `MailboxStore` with a 100 message mailbox cap per agent, full history, and receipt history; in-memory `Registry`; and `Router` with coordinator-only broadcast, `wakeRelay`, `progress`, receipt states (`queued`, `injected`, `failed`), and a wake budget of 20 wakes per peer per 10 minutes (`broker/src/mailbox.ts`, `broker/src/registry.ts`, `broker/src/router.ts`).
- Unit 2 (16 tests): Five tool handlers for `irc_join`, `irc_send`, `irc_wait`, `irc_roster`, and `irc_history` with cursor reads and `directOnly` filtering (`broker/src/handlers.ts`).
- Unit 3 (26 tests): `T3Client` for T3 Code HTTP MCP (`t3_thread_send`, `t3_thread_read`, `t3_thread_list`) with `initialize` handshake, `Mcp-Session-Id` tracking, bearer token file reads, SSE parsing, `T3_CLI_FALLBACK=1` CLI support, thread verification on `irc_join`, and `refreshRegistryFromT3` (`broker/src/t3client.ts`).
- Unit 4 (36 tests): Held waits in `WaiterRegistry` and `handlers.waitHeld`, router notification after direct appends, pure `parseMilestoneEvent` for `thread.run_settled` and `notifySettled` in `broker/src/webhook.ts`, and `T3Client.pollRunSettled` over `t3_thread_read` (`broker/src/waiters.ts`, `broker/src/webhook.ts`, `broker/src/t3client.ts`).
- Server slice (50 tests): `parseBrokerConfig`, `buildBroker`, `pollOnce`, `startPolling`, MCP stdio server (`broker/src/mcp.ts`), Streamable HTTP transport on `/mcp` with per-session MCP servers sharing one store and waiter registry (`broker/src/http.ts`), and process entry point with `SIGINT`/`SIGTERM` shutdown (`broker/src/config.ts`, `broker/src/server.ts`, `broker/src/index.ts`).
- Delivery mode (57 tests): `delivery` parameter on `irc_send` (`steer` or `queue`, defaulting to `steer` across direct, room, and broadcast sends), with one-shot HTTP fallback from `steer` to `queue` when T3 reports no steerable run. `progress` and `wakeRelay` stay local.
- Joined gating (64 tests): Broker-stamped `joined` flag on `AgentRegistration`, rejection of caller-supplied `joined` on `irc_join`, unjoined startup-seeded threads from `refreshRegistryFromT3`, joined-only filtering in `irc_roster`, rooms, and broadcasts, and named `failed` receipts for unknown or unjoined direct targets (`Unknown or unjoined agent "<id>".`) and senders (`Unknown sender "<id>".`).
- Release hygiene: MIT `LICENSE`, `broker/package.json` `description` and `license` metadata, expanded `.gitignore` rules for root/nested SQLite files, WAL/SHM/journal files, `.env`, logs, and `.DS_Store`, `JoinInput` type fix in `parseJoin` (`broker/src/mcp.ts`), and aligned documentation.

### Verification

- Automated suite: 64 tests pass, 0 fail on Node.js v26.15.1 (`cd broker && npm test`).
- Live checks recorded in git history: Unit 3 CLI and HTTP live checks passed (`4fb898f`), and a live two-thread round trip over Streamable HTTP passed with join, `injected` receipt, and held wait resolved with message id `899fb125-3d1a-4906-aea9-dfb3fbc1e5f5` (`2a83fd3`).
- Release testing cycle also reported a passing 6-thread IRC testing run (no log artifact committed in this repository).

### Known limits

- Streamable HTTP binds to loopback (`127.0.0.1`) by default.
- Pi needs manual MCP config because T3 Code does not auto-inject shared MCP servers into Pi yet.
- CLI fallback (`T3_CLI_FALLBACK=1`) ignores `delivery` mode.
- `pollRunSettled` and `pollSettledThread` need HTTP reads through `t3_thread_read` and return `false` in CLI fallback.
- No HTTP webhook receiver exists yet; `server.ts` polls `t3_thread_read` on `BROKER_POLL_MS` (default `5000` ms).
- The registry and wake budget live in memory only, so agents must call `irc_join` again after a broker restart.
- `t3_thread_launch` and `t3_thread_wait` are not implemented in `T3Client`.
- Receipt states in code are `queued`, `injected`, and `failed`, and `irc_roster` does not report busy or idle state yet.
- Vercel Board remains a deferred lab experiment in `lab/board-spike/`.
