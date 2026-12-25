# t3-IRC research notes

Verified against the `can1357/oh-my-pi` and `pingdotgg/t3code` repositories on 2026-12-25. The README braindump mixes real file paths with wrong version numbers, misattributed citations, and claims that conflict with the source.

## What oh-my-pi's IRC code does

The `packages/coding-agent/src/irc/` directory contains six files: `bus.ts`, `irc-types.ts`, `messaging.ts`, `mesh.ts`, `mesh-link.ts`, `mesh-protocol.ts`.

`IrcBus` (`bus.ts`) is a process-global mailbox bus for agent-to-agent messages. Its API has `send`, `wait`, `take`, `park`, `unansweredSends`, `sentSince`, `lastMessageAt`, `unreadCount`, `recordReply`, `attachReceiver`, `hasReceiver`, and `handToReceiver`. A `send` returns one receipt per recipient with outcome `injected`, `woken`, `revived`, or `failed`. Each mailbox holds at most 100 messages and drops the oldest beyond that cap. Each `from` to `to` pair keeps a 280-character excerpt of the last message for wait and progress tracking.

Delivery goes through `AgentRegistry` and `AgentLifecycleManager`. A parked or killed recipient is revived from its transcript. An idle recipient gets a real turn. A busy recipient gets the message as a non-interrupting aside at the next step boundary. `irc-types.ts` defines three flags that prevent reply loops: `broadcast` (only the main agent can broadcast), `wakeRelay` (a woken agent's stop output, never a wake source), and `progress` (an acknowledgement that does not settle a `wait`).

`attachReceiver(agentId, receive)` is the extension hook. Its doc comment says it routes messages for "an agent with no local session (one an extension runs elsewhere)" to `receive`. `handToReceiver` lets an operator message that receiver directly, bypassing send marks, the main transcript, and the mesh.

The bus is not limited to one process. `mesh.ts`, `mesh-link.ts`, and `mesh-protocol.ts` implement an agent mesh across omp instances on the same machine. When `cfgTaskCrossInstance` is enabled, `bindAgentMesh` opens an LF-delimited JSON tunnel to the daemon's `agents` room unit in the global scope (protocol version 3). Instances are addressed `agent://<pid>` for the main agent and `agent://<pid>/<id>` for a subagent. The room only forwards; the recipient's local `IrcBus` decides how the message lands. `#deliver` falls through to `agentMesh()` for remote addresses unless `localOnly` is set. A `WakeBudget` caps an instance at 20 wakes of a given peer per 10 minutes to stop two unattended instances from ping-ponging. Receipts time out after 40 seconds.

`docs/extensions.md` describes how to extend omp or Pi: a TS/JS module exporting a default factory that takes `ExtensionAPI`, then calls `pi.on`, `pi.registerTool`, `pi.registerCommand`, and runtime actions after `ExtensionRunner.initialize`. Action methods called during module load throw `ExtensionRuntimeNotInitializedError`.

## What T3 Code actually has

Orchestrator V2 ships as an MCP toolkit at `apps/server/src/mcp/toolkits/orchestrator/tools.ts`, with schemas in `packages/contracts/src/orchestratorMcp.ts`. Tools include `delegate_task`, `task_status`, `task_cancel`, `orchestrator_capabilities`, `create_threads`, `t3_thread_send`, `t3_thread_read`, `t3_thread_wait`, `t3_thread_list`, `t3_thread_interrupt`, `t3_thread_force_stop`, `t3_worktree_handoff`, `t3_background_wait`, `t3_environment_links`, `t3_thread_configure`, and scheduled task tools. `delegate_task`, `task_status`, and `task_cancel` carry `hiddenFromOutsideClients`, so outside agents cannot call them.

`docs/user/outside-agents.md` gives external clients two routes: OAuth over `https://<environment-address>/mcp` (or `t3 mcp url` on a headless host) and host scripts such as `t3 thread start`, `t3 thread send --wait`, `t3 thread show --json`, `t3 thread list`, and `t3 thread settle`. Outside agents use `t3_thread_launch` plus `t3_thread_wait` or `t3_thread_read`. The server also emits MCP Events over HTTPS webhooks with up to 1-hour leases and 1,000 buffered milestones in memory.

`docs/user/tools.md` documents MCP server sharing. Shared servers go to Claude, Codex, Grok Build, OpenCode, GitHub Copilot, Antigravity, Kiro, fx, and ACP agents. The last line states: "Muse Code and Pi aren't supported yet." That confirms the README's Pi MCP-sharing limitation, with the current docs as the source.

`docs/user/providers-pi.md` requires Pi **0.84.3+** and Node.js **22.19+**. It also distinguishes T3 `delegate_task` child threads from Pi's example `subagent` extension, which only displays progress and results. `docs/user/subagents.md` makes the same split between T3-delegated and provider-native subagents.

`packages/provider-core/src/server/ProviderAdapter.ts`, `apps/web/src/session-logic.ts`, `OrchestrationCommand`, and `OrchestrationEvent` exist in main. `derivePendingApprovals` appears in `apps/web/src/session-logic.ts`. Code search for `deriveWorkLogEntries` and `isLatestTurnSettled` returns zero results in main.

There is no plugin system in `pingdotgg/t3code` main. No `docs/user/plugins.md`, `docs/internals/plugins.md`, or `packages/plugin-sdk` exists. PR #40222 ("make T3 Code features replaceable plugins with hot reload") is open with 1,331 changed files, 54,603 additions, and `mergeable: false` as of 2026-12-23. PR #33606 and PR #3993 closed without merging. Discussions #31472 and #54452 contain plugin designs and prototype forks. Building against any of these APIs today means building against an unreleased design.

## Fact check of the README braindump

| README claim | Verdict | Evidence |
| --- | --- | --- |
| `can1357/oh-my-pi/tree/main/packages/coding-agent/src/irc` is worth inspecting | True | Six files, described above. |
| T3 Code supports Pi 0.80.5+, 1.0 recommended | Outdated | `docs/user/providers-pi.md` says 0.84.3+, Node 22.19+. The 0.80.5+ figure appears on flaviocopes.com. |
| `apps/server/src/mcp/toolkits/orchestrator/tools.ts` and `packages/contracts/src/orchestratorMcp.ts` define the orchestrator tools and schemas | True | Both exist on main. |
| `session-logic.ts` has `derivePendingApprovals`, `deriveWorkLogEntries`, `isLatestTurnSettled` | Partly false | `apps/web/src/session-logic.ts` has `derivePendingApprovals`; the other two names return no hits. |
| `ProviderAdapter` with `startSession`, `sendTurn`, `interruptTurn` | Partly true | `ProviderAdapter.ts` exists in `packages/provider-core/src/server/`. |
| `openorchestrators.org/news/t3-code-v2-cross-harness-delegation/` explains IrcBus and oh-my-pi integration | False | The article covers T3 Code 0.1.0 and Orchestrator V2. It does not mention oh-my-pi, IrcBus, or Pi versions. |
| `openorchestrators.org/players/t3-code/` documents IrcBus integration and the `/mcp` endpoint | Partly false | It documents `/mcp` and lists Pi among supported CLIs. It never mentions oh-my-pi or IrcBus. |
| T3 injects an orchestrator MCP endpoint with thread-scoped credentials | True | `docs/user/outside-agents.md` and openorchestrators both describe `/mcp` with scoped credentials; `hiddenFromOutsideClients` restricts the delegation tools. |
| Pi does not get auto-injected global MCP servers | True | `docs/user/tools.md` and flaviocopes.com both state Pi and Muse Code are not supported yet. |
| IrcBus is only process-global, so cross-process bridging must be written from scratch | False | `mesh-link.ts`, `mesh-protocol.ts`, and `mesh.ts` already bridge omp instances through the daemon `agents` room. `attachReceiver` already exposes an extension hook. |
| Write an omp extension to bridge IrcBus to T3 threads | Plausible, underspecified | The extension API and `attachReceiver` exist, but the README does not address auth to `/mcp`, thread identity mapping, or delivery receipts. |

## Paths to build on

1. **MCP server registered in T3 Code.** Write a Node or Bun MCP server exposing IRC-style tools (`send`, `wait`, `roster`, `history`), add it under `mcpServers` in `~/.t3/userdata/settings.json`, and call `t3 thread` CLI commands from it. Works today for Claude, Codex, OpenCode, Grok Build, and ACP agents. Pi sessions will not receive these tools until T3 adds Pi to its MCP gateway.
2. **Pi or omp extension.** Write an `ExtensionAPI` module that registers tools and commands, and bridges to `IrcBus.global().attachReceiver`. Works inside Pi or omp threads launched by T3 Code. Cross-instance omp messaging is already available through the built-in mesh; bridging to other T3 providers still needs a broker.
3. **Standalone broker process.** Run one process that speaks T3's `/mcp` endpoint with OAuth and exposes a message bus over its own MCP or HTTP interface. Outside-agent limits apply: use `t3_thread_launch`, `t3_thread_wait`, and `t3_thread_read` instead of `delegate_task`. Webhook events can drive delivery notifications. Works across every provider that T3 drives, with a separate service to run and authorize.
4. **T3 native plugin.** Track PR #40222. No stable API exists yet.

The core design question is whether agent-to-agent messages need to flow between different T3 providers or only between omp or Pi sessions. Option 2 covers the latter with the least new code; option 3 covers the former.
