# Tandem fork rebase history

Per-release notes for the Tandem fork (see `FORK.md`): what each upstream
release changed under the carried commits and how conflicts were resolved.
Append one paragraph per release; `scripts/tandem-rebase.ts` appends the line
for a clean rebase itself.

As of 19.4.0 none of the four PRs is merged and upstream has no equivalent
ACP changes (the existing end-of-prompt `usage_update` predates the fork).
18.14.2's ACP session-handle change (#17517) is adjacent but unrelated; the
carried PRs were adapted to address updates by `record.protocolSessionId`.

18.15.0 (#17384, `_omp/compaction/*` notifications) moved the lifetime event
subscription back into session creation, gated by `lifetimeUpdatesReady`, and
made `#handleLifetimeEvent` synchronous. On rebase, #14797's
`resumePromptUnsubscribe` and #15043's `subagents.dispose()` were kept
alongside upstream's new dispose steps; #15043's interim root-IRC branch in
`#handleLifetimeEvent` is dropped by its own later commit, which routes root
IRC through the subagent stream instead.

18.16.0 rewrote the ACP runtime validators in `packages/utils/src/acp/schema.ts`
from hand-written type guards to arktype (`@oh-my-pi/omptype`) schemas. On
rebase, #15043's `subagent_update` / `session_message` checks were re-expressed
as arms of upstream's `SessionUpdate` union (optional `title`, `description`,
`state`, `senderSessionId`, `recipientSessionId`, typed `content`), plus a
`SubagentWorkState` narrow for idle `stopReason`/`error` and a notification-level
narrow rejecting a `subagent_update` that names its own parent session.

18.17.0 moved `unwrapHashlineHeaderPath` into `tools/hashline-header-path.ts`
(no longer exported from `plan-mode-guard.ts`); #15043's ACP write-target
normalization now imports it from there. 18.17.0's worker-thread subagents and
ACP changes otherwise rebased cleanly.

18.18.0 rebased cleanly with no conflicts; its ACP-adjacent changes
(`display.shellVisualization` trace omission, subagent MCP grant routing) do
not overlap the carried PRs.

18.18.1 rebased cleanly with no conflicts; it has no ACP changes.

18.18.2 added `deferAgentInitiatedTurns` to the ACP client bridge, which
conflicted with #15043's subagent stream setup; both were kept. 18.18.2 also
(#18400) holds a frozen tool-roster change out of a prefix-bound prompt, so
`refreshBaseSystemPrompt()` re-renders the held roster and kept #14797's
resumed session without MCP routes. #14797 now passes
`refreshBaseSystemPrompt(undefined, { absorbHeldRoster: true })` (a new
`SessionTools`/`AgentSession` option, folded into its commit) while no provider
turn has run since resume.
18.18.2's new ACP follow-up test (`agent-session-async-delivery.test.ts`)
expected a follow-up chunk while an earlier `sessionUpdate` was still held;
#12716 delivers prompt updates in arrival order, so the glue commit
`fix(acp): settle the prompt after async follow-ups drain off the event chain`
moves that assertion after the held update is released.

18.18.3 rebased cleanly with no conflicts; its changes (html form elicitation
for `ask`, zsh/shell perf, todo phase defaults) do not overlap the carried PRs.

18.18.4 and 18.18.5 rebased cleanly with no conflicts; neither touches the ACP
mode or ACP schema code.

18.18.6 rebased cleanly with no conflicts; its only ACP change records the
plan-approval mode change in the session log and does not overlap the carried
PRs.

18.18.7 rebased cleanly with no conflicts; it has no ACP changes (saved-reset
auto-redeem settings, LiteLLM usage budgets, Windows shell fixes, catalog rows).

18.18.8 rebased cleanly with no conflicts; it has no ACP changes (Claude
usage-block healing, browser/natives fixes, a reverted publish tool, catalog
rows).

18.18.9 rebased cleanly with no conflicts; it has no ACP changes outside
an `acp-builtins` test (OAuth account selection, catalog rows, misc fixes).

18.19.0 rebased cleanly with no conflicts; its only ACP change drops the
`blocked` todo status from the ACP plan mapper, and its task-tool rework
(`task.steps`, removed `task.file`) does not overlap #15043's subagent sessions.

18.20.0 rebased cleanly with no conflicts; its ACP changes (`ask` form "Other"
box placement, surfacing client errors from a failed `ask` form) do not overlap
the carried PRs.

18.20.2 (18.20.1 had no ACP-relevant changes) conflicted twice in
`acp-agent.ts`. Upstream fd497cbddd/1e20decfee now bill the end-of-turn
`usage_update` with the session's subagent-tree cost (`#sessionTreeCost`);
#12716's `#emitUsageUpdate` keeps upstream's helpers and uses that tree cost
for its mid-prompt sends too. Upstream 623e1fac34 passes `promptTurn` to
`#waitForAcpPromptIdle` and returns early once a follow-up turn's `agent_end`
settled the prompt; the glue commit's `#finishPromptAfterIdle` now does the
same, both after the idle wait and after the event chain drains. #15043's
test import of `MAIN_AGENT_ID` was merged into upstream's new `AgentRegistry`
import.

18.20.3 rebased cleanly with no conflicts; its ACP changes (form elicitation
message no longer repeats field questions, `mcp.startupTimeoutMs` honored for
client-declared MCP servers) do not overlap the carried PRs.

18.21.0 rebased cleanly with no conflicts; its only ACP-adjacent change
(b44ae71d27, rescoping project-discovered capabilities on `/move`) does not
overlap the carried PRs.

19.0.0 (867 commits since 18.21.0, including 18.22.x) rebased cleanly with no
conflicts. Its ACP-adjacent changes (`tools/acp-bridge.ts`, intent tracing off by
default in ACP sessions) do not overlap the carried PRs. Its
`executeBash` zsh-PTY-prompt test (#17210) fails locally on plain `v19.0.0` too,
so it is environmental, not fork-caused.

19.1.0 rebased with no conflicts but broke #14797's regression test twice.
Upstream de21c0ac45 renamed the prompt section `## MCP Tool Routes` to
`## MCP Tool Commands`, and 19.1.0's MCP host caches discovery per upstream
across managers in one process, so the resumed ACP session reused the first
session's tool list and never hit the late-tools path. The test (folded into
#14797's commit) now matches the new heading and resumes against a distinct
server URL path so discovery runs afresh; with the fork's
`absorbHeldRoster` refresh disabled both cases still fail, so #14797 remains
needed.

19.1.1 (575 commits) rebased with no conflicts and no ACP-mode changes, but
`McpServer` now types badly through an object spread of a union member, so
#14797's regression test (folded into its commit) spells out the resumed
HTTP server literal instead of spreading `servers[0]`. Its browser-relay
(`browser-background-input`, `browser-relay-tab-isolation`) and
`transcript-presenter` test failures reproduce on plain `v19.1.1` locally, so
they are environmental, not fork-caused.

19.2.0 moved the TUI-facing modules that 19.x had relocated into `@oh-my-pi/pi-tui`
back into coding-agent (`modes/view-model/*`, `session/transcript/*`,
`tools/html-form/*`, `task/session-observer-registry`). The carried commits'
imports were re-pointed at the new paths (#12716: `ContextUsage` from
`modes/view-model/status-line/types`, in `acp-agent.ts` and its test; #15043:
`EventBus` beside upstream's local `canonicalizeMessage`, and
`unwrapHashlineHeaderPath` beside upstream's local `TodoStatus`). #15043 also
returns `subagentEventBus` from upstream's reshaped ACP session factory in
`main.ts` (now with scoped-model refresh), and the Yolo mode is pushed after
upstream's new `--no-tools` Plan-mode gate. On 2026-11-25 upstream's stale bot
closed #12716 and #14797 unmerged (branches kept); they would need reopening for
the fork to retire.

19.2.1 (117 commits) rebased cleanly with no conflicts. Its only ACP change
(saved Copilot 1M models surviving session load/resume during a background
catalog refresh) does not overlap the carried PRs. #14472 and #15043 remain
open; #12716 and #14797 remain closed unmerged.

19.4.0 (2717 commits since 19.2.1, including 19.3.0) changed no carried
source file in a conflicting way; every conflict was in tests. Upstream
compacted `agent-session-acp-permission.test.ts` onto shared helpers
(`gate`, `run`, `selected`, `bridge.requests`, `wrapWithoutUi`), so #14472's
per-command grant tests and the Yolo-mode tests were re-expressed with them,
and the glue commit's expectation now lives in upstream's merged
`always-ask ACP bash` test. Upstream also trimmed the `acp-agent.test.ts` fake
session (no `listeners()`, its own `getContextUsage`), folded the
missing-plan-file case into the plan-mode test, and turned the ACP schema
tests into an `it.each` table: #12716 now adds back only `listeners()` to the
fake, Yolo adds `isAcpYolo`/`setAcpYolo` to the trimmed fakes, #15043's
`subagent_update`/`session_message` schema checks are a standalone test, and
#15043 creates `subagentEventBus` beside upstream's reshaped trusted-extension
loading in `main.ts` and keeps `AcpEventMapperOptions` exported. #14472 was
closed unmerged by upstream's stale bot after 19.2.1, so only #15043 remains
open; 19.4.0's ACP changes (shared credit roll-up for `usage_update` cost,
interrupted-turn labelling, plan-file readers) do not cover any carried PR.

19.4.1 (384 commits) conflicted only in the Yolo-mode commit. Upstream now
resolves the approval policy (and throws on `deny`) for every ACP-gated tool
before the bash branch instead of only inside it; the Yolo commit now just
feeds `#acpYoloOverride ?? #autoApprove` into that hoisted resolution, and its
two tests sit after upstream's new interceptor/deny tests in
`agent-session-acp-permission.test.ts`. 19.4.1's ACP changes (busy prompts
queue instead of failing, resumable signal-interrupted turns) do not cover any
carried PR; #15043 is still open.

On 2026-12-02 the branch history was squashed to one commit per carried PR
plus the Tandem-only commits (the tree was unchanged), and rebases became
scripted (`scripts/tandem-rebase.ts`, `.github/workflows/tandem-rebase.yml`).

19.4.2 conflicted in three carried commits. Upstream's `acp-agent.ts` now
resolves a turn's outcome through `#resolvePromptOutcome` (refusal versus
`RequestError.internalError`) instead of `#resolveStopReason`, so the
async-follow-up commit's `#finishPromptAfterIdle` ends with that outcome
handling, and #15043 keeps upstream's `#resolvePromptOutcome` body (its
`acpStopReasonForAssistant` helper now serves only the subagent streams in
`acp-subagents.ts`, where `acp-agent.ts` no longer imports it). Upstream
replaced the ACP SDK's `RequestError` with its own in `@oh-my-pi/pi-utils/acp`,
which has no `invalidRequest`; `AcpSubagentStreams#reviveChild` now builds the
same `-32600` error with `new RequestError(...)`, folded into the #15043
commit. The `acp-agent.ts` import blocks (`Snowflake`, `AIError`,
`acpPlanNotApprovedPrompt`, `CollabController`, collab settings) and the test
helper imports in `acp-agent.test.ts` were merged keeping both sides in the
Collab-rooms commit. No carried PR is covered by upstream; #15043 is still
open.

19.4.3 conflicted in two carried commits. In #15043, upstream's
`acp-agent.ts` bootstrap timer now catches a failed `#emitBootstrapUpdates`
(the client may close right after `session/new`), so the commit keeps that
`.catch` handler and adds `record.subagents?.start()` before it. In the
subagent-prompting commit the `acp-agent.ts` import block merged both sides
(`loadAllMCPConfigs` from upstream, `IrcBus` and `ircIncomingTemplate` from the
fork). The scripted rebase also dropped two picks to transient partial-clone
object fetches (`#14797` and later `avoid duplicating structured tool output`
and the subagent-prompting commit); they were re-applied by hand and the
history was reordered back to the original commit order. No carried PR is
covered by upstream; #15043 is still open.

19.4.4 conflicted only in the #15043 commit, in `agent-session.ts`. Upstream
added a guard at the top of `#startTurnObservation` (return `undefined` while
`#continuationOwners > 0`, so a task executor's monitor is not doubled by a
second observer); the fork had given the same method a `context?:
TurnObservationContext` parameter that it passes to `#ircWakeTurnObserver`.
Resolved by keeping upstream's guard and the fork's new signature. No carried
PR is covered by upstream's 19.4.2-19.4.4 changes; #15043 is still open.

19.4.5 conflicted twice. In the subagent-session commit (#15043), upstream
added `requestUsageReports` from `slash-commands/helpers/usage-report` beside
the import where the fork adds `escapeHarnessTags` in `acp-agent.ts`; both
imports are kept. In the steer/compaction fix, upstream's
`AgentSession.#disconnectFromAgent` now returns an
`#agentDisconnectGeneration` number; the fork's `forwardToolEvents` option and
`#unsubscribeToolEventForwarding` reset were merged into that version, which
keeps the generation return. No carried PR is covered by upstream; #15043 is
still open.

19.4.7 rebased cleanly with no conflicts.

19.4.8 rebased cleanly with no conflicts.

19.4.9 conflicted in four carried commits, all in `acp-agent.ts` or
`acp-agent.test.ts`. Upstream added `prePlanModel` and `planModelSync` to
`ManagedSessionRecord` (and its factory) beside where #14797 adds
`resumePromptPending` and `resumePromptUnsubscribe`; both field sets are kept.
In the subagent-session commit (#15043), upstream's `ConfiguredThinkingLevel`
import from `utils/render-utils` and the fork's `EventBus` import (source and
`acp-agent.test.ts`) are both kept. In the Yolo-mode commit, upstream added a
plan-model test ("reports the configured plan model and restores the active
model and effort on Default") where the fork adds its yolo test; both tests
are kept, and the duplicated plan-proposal test header from the conflict was
dropped. In the subagent prompt/cancel/handoff commit, upstream's
`routedModelsAreEqual` import from `@oh-my-pi/pi-catalog/models` and the fork's
`Snowflake` import from `@oh-my-pi/pi-utils` are both kept. No carried PR is
covered by upstream; #15043 is still open.

19.4.10 conflicted in three carried commits and needed one test-driven fix.
In #14797, upstream's `ManagedSessionRecord` cleanup in `acp-agent.ts` now
resets `pendingLifetimeNotifications` (it generalized the compaction-only
buffer to also carry `_omp/retry/*` notifications), so `#disposeSessionRecord`
keeps that reset plus the fork's `resumePromptUnsubscribe`. In #15043 the
record factory likewise keeps `pendingLifetimeNotifications` beside the fork's
`subagents`. In the subagent prompt/cancel/handoff commit, upstream's
`attachIrcWakeTurnMonitor` in `task/executor.ts` added `undriven: true` to the
wake turn's finalize call; the fork's `publishMessageResult` now uses
`deliverUserResult` instead of `userPrompted`, and both keep `undriven`. In the
steer/`compaction_update` commit, upstream's `AcpLifetimeNotification` type is
kept as the buffer type, widened to also accept the fork's `{ update:
CompactionUpdate }` variant; `#deliverCompactionNotification` is folded into
upstream's `#deliverLifetimeNotification`, and the `activeCompaction` field is
added to the record. Upstream also made `mcpServers` required on
`ResumeSessionRequest`, so the `resumeSession` call in the system-prompt-append
test passes `mcpServers: []`. Upstream's new cancel-failure test ("does not
re-open backgrounded tool calls") failed against the #12716 event chain,
because a cancel could land while a call's `tool_execution_end` was still
queued, and its still-queued `tool_call` handler then re-opened the call.
`AcpAgent#trackPromptEvent` now drops a call from `openToolCallIds` when its
end arrives and records it in the new `endedToolCallIds`, so the queued
handler does not re-add it; this is folded into the #12716 commit. No carried
PR is covered by upstream; #15043 is still open.

19.4.11 rebased cleanly with no conflicts.

19.5.0 rebased cleanly with no conflicts.

19.5.1 hit two conflicts and then rebased cleanly. In #14797 (restore MCP
tool routes before the first resumed prompt), upstream added
`SessionTools#refreshToolCatalog` directly above `#prepareBaseSystemPrompt` in
`session/session-tools.ts`, so the hunk collided with the fork's new
`absorbHeldRoster` parameter on `#prepareBaseSystemPrompt`. Both are kept:
upstream's `refreshToolCatalog` and the fork's two-parameter signature. In
#15043 (ACP subagent sessions), `test/acp-agent.test.ts` gained
`undiscoveredModels` in `HarnessOptions` upstream, beside the fork's
`subagentEventBus`; both options are kept. In the read-only Collab rooms
commit, the import block of `modes/acp/acp-agent.ts` gained upstream's
`formatModelStringWithRouting`/`resolveExactModelIdentity` import from
`config/model-resolver` beside the fork's `CollabController` and
`cfgCollabAutoStart` imports; all are kept, in alphabetical order. No carried
PR is covered by upstream.

19.6.0 rebased cleanly, but `bun run check:ts` then failed. Upstream widened
the content of a user message to `UserContentBlock`, which now includes
`VideoReferenceContent` (a `video` block with no `uri`). In the "let clients
prompt, cancel and hand off subagent sessions" commit,
`mapChildEvent` in `modes/acp/acp-subagents.ts` passed that content straight
into the `session_message` update's ACP `ContentBlock[]`, which no longer
type-checked. A new `toAcpContent` helper there maps a video block to its
preview image, or to a text note naming the source path when it has none;
text, image and audio pass through. The fix is folded into that commit. No
carried PR is covered by upstream.

19.6.1 rebased cleanly with no conflicts.

19.7.0 hit conflicts in `modes/acp/acp-agent.ts` and `session/`. Upstream
dropped the per-record `promptEventChain`: `#trackPromptEvent` now keeps the
handlers on `PromptTurnState.promptEventHandlers`, runs them concurrently, and
lets the one `settlementHandler` that owns `agent_end` drain the rest before
settling. In #12716, the fork's `usageSnapshot` (sampled at event arrival) is
kept and passed to `#handlePromptEvent`, and `#emitUsageUpdate` takes the turn
and checks `#canDeliver`. The arrival-ordered chain and `endedToolCallIds` are
gone, since concurrent handlers register tool calls synchronously. To keep
usage figures in arrival order, `usage_update` sends now go through the new
`#queueUsageUpdate`, chained on `ManagedSessionRecord.usageTail` and behind the
event's own handler; `#emitEndOfTurnUpdates` uses it too. The compaction
commit's `#queueCompactionUsageUpdate` and `#deliverLifetimeNotification` used
the removed chain, so they wait on the turn's in-flight handlers
(`#queuedPromptEvents`) instead. `#promptWithSubagentMessage` passes
`record.promptTurn` to `#waitForPromptEventHandlers`, and the context-marker
`usage_update` passes no turn. In #14797, upstream replaced
`SessionTools#refreshBaseSystemPrompt` and the held-roster logic with
`proposeHeadRefresh`, and a head no request has sent now folds for free, so
`absorbHeldRoster`, `resumePromptPending` and its `turn_start` subscription
were dropped; the `onToolsChanged` callback still returns its promise. The
resume test now waits on `refreshMCPTools` and passes. #15043's
`dispatch()` in `#runClientTurn` took upstream's `#ownsSettlement` guard on
rejection, and its `#disposeSessionRecord` keeps only `subagents.dispose()`.
The subscription-billing commit kept both the `#canDeliver` check and the
`usingSubscription` lookup. The fork's "settle the prompt after async
follow-ups drain" commit was dropped: upstream's `settlementHandler` drain
does the same, and the ordering change to
`agent-session-async-delivery.test.ts` no longer holds. The spawn-prompt
commit's child mock in the `acp-agent.test.ts` subagent test gained
`baseSystemPrompt: []`, which `#sendSpawnPrompt` now reads. No carried PR is
covered by upstream.

19.7.1 rebased cleanly with no conflicts.

19.8.1 rebased cleanly with no conflicts.

19.8.2 rebased cleanly with no conflicts.

19.8.6 (from 19.8.2) hit three conflicts. `packages/coding-agent/package.json`:
upstream added a `gen:tool-views` script and appended it to `prepack`; the
`build(tandem)` commit kept upstream's `prepack` and added `tandem:build`.
`acp-agent.ts`: upstream's `normalizePathForComparison` import (used by
`#assertMatchingCwd`) and #15043's `Snowflake` import were both kept. In
`agent-session.ts`, upstream replaced the `isStreaming` checks in
`joinActiveTurn` and `#queueUserMessage` with the claim-based
`#clientRunIsLive()`, which the "agent-initiated runs" and "resume a paused
run" commits had also edited. The merge uses `#clientRunIsLive()` there and
adds `#clientHeldPausedRun()` for the paused-run case. `#clientRunIsLive()`
now also holds for a streaming run with no client prompt in flight while the
ACP bridge keeps `session/prompt` open (`deferAgentInitiatedTurns === false`),
because the claim alone refused steers into agent-initiated runs
(`acp-agent.test.ts` "injects a steer into an agent-initiated run"). That fix
is folded into the "admit steers into agent-initiated runs" commit. No carried
PR is covered by upstream. `bun run check:ts` reported nine unused
`@ts-expect-error` errors (TS2578) in untouched upstream `prelude-definition.ts`
files; plain `v19.8.6` reported the same nine. The cause was
`.github/workflows/tandem-rebase.yml` installing `bun-version: latest` (1.5.0),
whose `bun check` types `with { type: "text" }` imports differently; upstream CI
pins 1.4.5, and the workflow now does too (separate `ci(tandem)` commit).

19.8.8 (from 19.8.6) hit three conflicts. In `acp-event-mapper.ts`, upstream
added a `message_end` branch that renders displayed custom messages with
`buildUserMessageChunks` and a `todo_updated` case where #15043 had added its
`message_end` IRC branch and `irc_message` case. Both are kept: with
`sessionMessages`, an `irc:incoming` record maps through
`mapIncomingAgentMessage` first (as replay does), and any other displayed custom
message falls through to upstream's chunks. #15043's `acp-agent.ts` import
conflict keeps `buildUserMessageChunks` and
`clearLiveAssistantMessageAfterEvent`; the Yolo commit's keeps upstream's
`ACP_HOST_FEATURES` beside `ACP_YOLO_MODE_ID`; the subagent-driving commit's
`acp-event-mapper.ts` import keeps `ContentBlock` and `PromptResponse`.
`bun run check:ts` then reported TS7016 on text imports of JavaScript files:
upstream moved `.bun-version` to 1.5.0 and removed their `@ts-expect-error`
lines, while the workflow still installed 1.4.5. A new commit,
`build(tandem): keep text imports type-checking under Bun 1.4.5`, adds
`@ts-ignore` (accepted by both versions) to the `prelude-definition.ts` files,
`eval/touch-hook/stage.ts` and `mcp/eval-namespaces.ts`; it can be dropped once
rebases run on 1.5.0. The `ci(tandem)` pin commit now reads `.bun-version`
instead of naming a version. No carried PR is covered by upstream.

19.8.10 (from 19.8.9) hit two conflicts. Upstream moved ACP bash into omp's
embedded shell, adding `AcpDisplayTerminals` (`acp-display-terminals.ts`) for
live terminal cards and removing the client `createTerminal` bridge along with
the mapper's `terminalId` content. In #15043, `#createManagedSessionRecord`'s
caller in `acp-agent.ts` now sets `record.displayTerminals` and then
`record.subagents`, the import from `acp-event-mapper` keeps upstream's
`displayedNoteContent` beside `clearLiveAssistantMessageAfterEvent`, and
`acp-event-mapper.ts` keeps both upstream's async-result imports and
`recoverConflictUriPrefix`. In `acp-event-mapper.test.ts`, the "avoid
duplicating structured tool output" commit keeps its two structured-text rows
in an `it.each` that replaces upstream's single plain-string test; the two
`terminalId` rows it had carried along are gone with upstream's support for
them. No carried PR is covered by upstream.

19.8.11 rebased cleanly with no conflicts.

19.8.12 rebased cleanly with no conflicts.

19.8.14 rebased cleanly with no conflicts.

19.8.15 (from 19.8.14) hit two conflicts. In `agent-session-acp-permission.test.ts`,
upstream added stale-approval tests (a session or cwd change now discards a
pending approval) where #14472 had added its per-command tests; both are kept.
Upstream's in-place extension reload (`/reload`, #15774) rewrote
`extensions/loader.ts` around a rebindable `binding.runtime`, which conflicted
with the "context gauge markers" commit: `bindFactory`/`ExtensionEventBus` and
the marker helpers are both kept, and `setContextMarkers` notifies through the
new `#runtime` getter so a reloaded extension reaches the live session's
listeners. A reload also swaps extensions, and their markers, without calling
`setContextMarkers`, so `ExtensionRunner.onContextMarkersChanged` now also fires
on `onSuspensionChange` (upstream raises it after a reload); `acp-agent.test.ts`
covers it. Both fixes are folded into that commit. No carried PR is covered by
upstream.

After 19.8.15 the fork's edits to `packages/*/CHANGELOG.md` were removed from
every carried commit. Upstream archives old releases out of those files, and
each rebase had kept the archived sections as fork additions (about 2,560
lines). `chore(tandem): record carried ACP PRs in Unreleased changelogs` and
the #21517 commit held nothing else and are gone; their notes are in `FORK.md`.
`scripts/tandem-rebase.ts` now stops when a package changelog differs from the
tag.

19.8.16 (from 19.8.15) hit one conflict. Upstream made `getApprovalMode()`
report the mode an ACP session enforces, moving the approval inputs out of the
permission gate in `session-tools.ts` into a new `#resolveApproval`, where the
Yolo commit had edited them inline. The fork keeps upstream's structure and
passes `#acpYoloOverride ?? #autoApprove` to `resolveApprovalFromContext` inside
`#resolveApproval`, so the gate and `getApprovalMode()` both follow the Yolo
session mode. `isAcpYolo`/`setAcpYolo` sit beside `#isExplicitAutoApproveMode`
as before. The fix is folded into the Yolo commit. No carried PR is covered by
upstream.

19.9.0 (100 commits) conflicted only in the read-only Collab-room commit, in
`CollabHost.#buildState` (`collab/host.ts`). Upstream added `modelPresets`
(`modelPresetsState`) to the state frame where the fork makes `contextUsage`
fall back to `session.getContextUsage()` without a status line; the resolution
keeps both. Upstream's new `Settings.onLayersChange` subscription in
`CollabHost` needs only the session settings, so ACP rooms rebroadcast preset
changes too. Upstream's other changes in carried files (yield-to-ask
cancellation in `AgentSession`, idle-shake savings threshold in
`SessionMaintenance`, subagent `compactionBoundaries` in `task/executor.ts`)
merged cleanly. 19.9.0 changes nothing under `modes/acp` and covers no carried
PR.

19.9.1 added ACP session titles (`session/set_title`, a client thread recorded
in the session header) and reworked session opening in `modes/acp/acp-agent.ts`.
`resumeSession` now goes through `#loadManagedSession`, which locks per thread
and session (`#withStoredSession`, `#serialize`). The handle map writer
(`#findHandleSession`, `#rememberHandleSession`) gave way to
`#currentSessions`, and the bootstrap title update moved into `#publishTitle`.
#15043 conflicted there: `resumeSession` keeps its `subagents.announceAll()`
before the new loader, and `#emitBootstrapUpdates` calls `#publishTitle` and
then `subagents.reportStates()`. In the read-only Collab-room commit,
`#closeManagedSession` keeps upstream's locks while prompt cancellation stays
in `#disposeSessionRecord`, beside the room shutdown. The appended-system-prompt
commit now passes `_meta` through upstream's `#loadManagedSession` to
`#openStoredSession`. Upstream no longer sends `session_info_update` for an
untitled session, so five transport tests in `acp-agent.test.ts` timed out
waiting for it: `connect` now treats `available_commands_update` as the end of
bootstrap, folded into the steering and `compaction_update` test commit (and
carried through the paused-run steer commit). 19.9.1 covers no carried PR.

19.9.2 changed `SlashCommandHostFeature` to finer-grained host capabilities
(`setPlanMode`, `reviewPlan`, `runLoopCommand`, `runGoalCommand`,
`startGuidedGoal`, `runTanCommand`), which rewrote `ACP_HOST_FEATURES` in
`modes/acp/acp-agent.ts` beside the Yolo mode commit's new `ACP_YOLO_MODE_ID`;
the resolution keeps upstream's table and adds the constant. The subagent
prompting commit conflicted in `session/agent-session-types.ts`, where upstream
added `CustomPromptOptions` at the spot of the fork's `TurnObservationContext`;
both stay. Upstream's other changes in carried files (`AgentSession`,
`SessionMaintenance`, `turn-recovery.ts`, `ai/src/types.ts`) merged cleanly.
19.9.2 covers no carried PR.
