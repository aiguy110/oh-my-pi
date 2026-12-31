# Tandem fork of oh-my-pi

Tandem installs `@oh-my-pi/pi-coding-agent` (ACP agent id `omp`) from this
branch (`tandem` on https://github.com/aiguy110/oh-my-pi) to carry upstream ACP
PRs that are not merged yet.

- Baseline: `upstream` at `a1f4b2567d` (the 19.9.1 release commit, tag
  `v19.9.1`), so the natives addon published for that version matches the tree.
- Package name is unchanged (`@oh-my-pi/pi-coding-agent`); the entry point is
  `packages/coding-agent/src/cli.ts`.

## Carried changes

| Upstream PR | What it adds |
| --- | --- |
| [#12716](https://github.com/can1357/oh-my-pi/pull/12716) | ACP `usage_update` after each assistant message and compaction |
| [#14472](https://github.com/can1357/oh-my-pi/pull/14472) | ACP `allow_always` bash grants keyed on the exact command bytes plus cwd |
| [#14797](https://github.com/can1357/oh-my-pi/pull/14797) | Restore MCP tool routes before the first resumed ACP prompt |
| [#15043](https://github.com/can1357/oh-my-pi/pull/15043) | Subagents exposed as ACP subagent sessions (`subagent_update`, `session_message`) |
| [#23331](https://github.com/can1357/oh-my-pi/pull/23331) | MCP servers on a 2025 handshake can elicit: `initialize` declares form elicitation and the server's `elicitation/create` reaches the calling session over the host tunnel (`omp/elicit`) |
| [#25096](https://github.com/can1357/oh-my-pi/pull/25096) | ACP `$/cancel_request` for an `elicitation/create` omp stopped waiting for (timeout, abort) |

- `feat(acp): accept appended system prompts from ACP clients` adds `_meta.systemPrompt.append`
  for newly created and reopened sessions. Offerable upstream; not yet proposed.
- `feat(acp): flag subscription billing on usage_update` adds
  `_meta.omp.usingSubscription` to every `usage_update`, so clients can mark
  `cost` as notional the way the TUI prints `S`/`(sub)`. Offerable upstream;
  not yet proposed.
- `feat(acp): list context gauge markers on usage_update` adds
  `_meta.omp.contextMarkers` to every `usage_update`: omp's auto-compact and
  speculative-summary thresholds (the points the TUI gauge marks) plus markers
  extensions set with the new `pi.setContextMarkers()`. A marker change, including
  one from an extension reload or suspension, sends a fresh `usage_update`. Offerable upstream; not yet proposed.
- `fix(acp): send usage_update as soon as any compaction ends` extends #12716
  from auto-compactions to manual ones (`/compact`, an extension's
  `ctx.compact()` such as the self-compact plugin), sent from the session
  lifetime subscription right after the compaction's own notification, so the
  client's gauge drops before an auto-continued run's first reply. Offerable
  upstream with #12716.
- `feat(acp): report account quota over quota/status` implements ACP's draft
  Quotas and Limits RFD (`src/modes/acp/acp-quota.ts`): the `quota` capability,
  `quota/status` without a session, and `quota/status_update` after a turn that
  changed the usage. Tandem reads every harness's quota this way. Prompts that hit
  a limit keep their internal error instead of `-32003`. Offerable upstream; not
  yet proposed.
- `fix(mcp): stop a call's deadline while the user is asked` holds a `tools/call`
  deadline while an MCP server's question is with the user (a 2025 server's
  `elicitation/create` or a 2026 `input_required` result) and gives the call the
  time it had left once they answer. A call that ends first closes its question.
  The `bash` command or eval cell the call was made from waits the same way.
  It also raises `MCP_MODULE_VERSION` to 2, so omp hosts MCP servers itself
  instead of through a running daemon that predates #23331. If upstream raises
  the version for its own change, take a higher number. Offerable upstream with
  #23331; not yet proposed.
- `feat(ai): record how each call is billed` stamps `billing` (`subscription`,
  `extraUsage`, `payPerUse`) on every assistant message from the credential that
  served it, and copies it with `responseId` onto `model_usage` entries. Tandem's
  call records read both from the transcripts. Offerable upstream; not yet
  proposed.

Tandem-only commits (never upstream):

- `test(acp): expect per-command allow_always grants with pattern policies`
  — glue needed for the carried PRs to coexist.
- `fix(acp): address subagent sessions by the advertised session handle` —
  glue for #15043 on 18.14.2: upstream #17517 lets the durable session change
  under an ACP handle, so subagent ids key on `protocolSessionId`.
- `fix(acp): avoid duplicating structured tool output` — the ACP event mapper
  no longer rejoins text blocks it already exposed as structured content;
  not yet proposed upstream.
- `feat(acp): add a Yolo session mode that skips permission prompts` — a third
  ACP session mode beside Default and Plan (`AgentSession.setAcpYolo`); not yet
  proposed upstream.
- `build(tandem): fetch the published pi-natives addon before packing` —
  `scripts/tandem-fetch-natives.ts`, run via `bun run tandem:build` in
  `packages/coding-agent`; downloads the prebuilt addon for the workspace
  version (integrity-checked) since this fork carries no Rust changes.

- `ci(tandem): automate fork rebases`: `scripts/tandem-rebase.ts`,
  `scripts/tandem-known-failures.txt`, `.github/workflows/tandem-rebase.yml`
  and `.github/tandem-rebase-agent.md` (see Rebasing below), plus the
  `Tandem fork` section of `AGENTS.md` (see Local checkouts below).

- `build(tandem): keep text imports type-checking under Bun 1.4.5` —
  `@ts-ignore` on upstream's JavaScript text imports; droppable once rebases
  run on upstream's `.bun-version` (1.5.0).

- `feat(acp): let clients prompt, cancel and hand off subagent sessions` —
  Tandem's interactive extension of #15043 (see below). Not yet proposed
  upstream.

- `feat(acp): host read-only Collab rooms` — ACP sessions publish a view link
  when `collab.autoStart` is `view`; Tandem retains control of the session.

- `fix(acp): admit steers into agent-initiated runs; report compaction via
  compaction_update` — `_session/steering` works during runs omp starts itself
  (such as background job results) while a `session/prompt` is open. Clients
  that advertise `clientCapabilities.session.compaction` get standard
  `compaction_update` updates for automatic and manual compaction, and a tool
  call that triggers compaction still shows its call and result.
- `fix(acp): let a steer resume a run paused under an open prompt` —
  `_session/steering` resumes a run paused on a background job or child agent
  instead of failing with `promptRequired`.
- `fix(tool-cli): bind @agent: references literally, not as @FILE` — tool
  commands no longer read Tandem's `@agent:<host>/<agent>` references as files.
- `fix(tui): let ←/→ move the cursor in a plugin's text setting` — in
  `/settings` → Plugins, instead of switching tabs.

## Driving subagent sessions (Tandem extension of #15043)

- Every `subagent_update` carries `_meta: { omp: { canPrompt, canCancel } }`,
  re-sent whenever either flag changes. A child is promptable when its
  session is live or its transcript is resumable, and cancellable while
  it runs with a live session.
- Once per child stream, when the child's local session first emits,
  `_meta.omp.spawnPrompt` carries the per-spawn block of its system prompt
  (`subagent-system-prompt.md`: Role, Context, Plan, Coop, Completion), so a
  client can show what the parent's `task` call gave the child beyond its
  assignment.
- `session/prompt` with a child id steers a running child at its next step
  boundary without interrupting it, or starts a new turn with an idle child
  (reviving it when parked). The response follows the child's idle
  `subagent_update`, with `cancelled`, `max_tokens`, `refusal` or `end_turn`.
  A child that can no longer be revived fails with `-32600`,
  `data: { sessionId, reason: "subagent_unavailable" }`.
- The turn's reply is not delivered as a result to the parent. A live parent
  in the same process gets a hidden `acp-subagent-user-turn` note instead,
  with the user message and reply truncated. The note enters the parent's
  context immediately when idle or with its next prompt when busy (an abort
  before then drops it). It never starts a turn.
- `session/cancel` with a child id aborts only that child's current run
  (including a prompt still reviving it). The parent keeps running and the
  child stays registered and promptable.
- `_omp/subagent/send_to_parent` with `{ sessionId: <child id>, text?: string }`
  sends `text`, or the child's latest reply by default (an `agent://<id>`
  pointer after a `yield`), to the parent as an IRC message from the child.
  An idle ACP root runs it as a client turn (`{ delivery: "turn", stopReason }`);
  the response waits for that turn and cancelling the root stops it. A busy
  root or a subagent parent returns `{ delivery: "injected" | "woken" | "revived" }`.
  With nothing to send the request fails with `-32602`, `reason: "no_result"`.
  `initialize` advertises `_meta.omp.subagentSendToParent: true` to clients
  that negotiated `subagents`.
- Only children seen live by this process are addressable. Restarting omp
  does not re-expose children of a reloaded session.

## Upstream coverage

As of 19.8.15 only #21517 is merged (since 19.4.2), and the fork no longer
carries a commit for it. #15043, #23331 and #25096 are still open, and merging
any of them would retire part of the fork; #12716, #14472 and #14797 were closed
unmerged by upstream's stale bot (branches kept), and the Tandem-only commits
above have no upstream equivalent, so retiring the fork also needs those
proposed and merged. Per-release notes on what
each upstream release changed under the carried commits, and how conflicts
were resolved, are in `FORK-HISTORY.md`.

## Rebasing

Rebase onto the upstream release **tag** `v<version>` (the version npm
publishes), never `upstream/main`: `tandem:build` downloads the published
`pi-natives` addon for the workspace version, which only matches the tree at
the tag.

    bun scripts/tandem-rebase.ts [--version X.Y.Z] [--push] [--sync]

The script reads the current baseline from `tandem-fork.json`, runs
`git rebase --onto v<new> v<old>`, then verifies: package changelogs identical
to the tag, `bun install
--frozen-lockfile`, `bun run tandem:build`, `bun run check:ts` (not
`bun check`: the fork carries no Rust, and `check:rs` costs ~6 min), the
focused tests, and `bun pm pack`. On success it records the new baseline
(manifest version, the Baseline bullet above, and a clean-rebase line in
`FORK-HISTORY.md`) in the branch's last commit, `tandem-fork: <ver>`, which
it rewrites each release instead of stacking a new one; bookkeeping-only
commits made since (FORK-HISTORY.md notes, known-failure entries) fold into
it. With `--push` it force-pushes with a lease. Tandem (`follow: auto`)
adopts the pushed tip on its next update check; `--sync` runs
`tandem acp sync omp` right away.

The history is one commit per carried PR (squashed; the original commit
subjects are listed in each body), then the Tandem-only commits, then
`tandem-fork: <ver>`. Fork commits never edit
`packages/*/CHANGELOG.md`: upstream archives old releases out of those files,
and a rebase would keep the archived text as a fork change. Describe changes
above instead. Fix a carried change by folding the fix into its commit
(`git commit --fixup` plus `rebase -i --autosquash`), not with a new commit.

Focused tests are the `*.test.ts` files the fork adds or changes relative to
the tag, run per package. The full suite takes ~25 min and its failures
reproduce on plain upstream or come from suite ordering. A focused test that
also fails on plain upstream goes into `scripts/tandem-known-failures.txt`
(`<file> > <describe…> > <test>` ids, as the script prints them).

When the script stops (exit 10 conflict, 11 check, 12 tests), resolve and
`git rebase --continue` as usual, add a paragraph to `FORK-HISTORY.md`
describing what upstream changed and how it was resolved, commit it, then run
`bun scripts/tandem-rebase.ts --resume --version <ver> [--push]`.

`.github/workflows/tandem-rebase.yml` runs the same script every six hours
(and on demand). When it stops, an AI agent gets the prompt
`.github/tandem-rebase-agent.md` and one attempt to finish the job before
`--resume`. If that fails too, the run pushes its work to
`tandem-wip/v<ver>`; the next run verifies that branch instead of rebasing
again (unless `tandem` gained commits since) and deletes it once the rebase
is pushed. Focused tests run with a 15 s per-test timeout, and a failing file
runs once more; a test that passes then is logged as flaky. Setup (secrets and
variables) is documented at the top of the workflow.

18.15.0 and later require Bun >= 1.4.4 at startup (`cli.ts`); run the tests and
the ACP server with Tandem's Bun (`~/.tandem/bun/bun`), not an older system Bun.

## Local checkouts

Every rebase force-pushes `origin/tandem`, so a local `tandem` branch goes
stale and never fast-forwards. Tandem creates agent worktrees from the main
checkout's `HEAD`, so a stale local `tandem` puts new work on an old baseline.
Keep it equal to `origin/tandem`:

    git fetch origin
    git log --format=%s origin/tandem..tandem   # local-only commits, if any
    git checkout tandem && git reset --hard origin/tandem

Reset only when every subject the `git log` prints is already on
`origin/tandem` (a rebase rewrites shas, so compare subjects or squash
bodies); otherwise land those commits on `origin/tandem` first. When `tandem`
is checked out in another worktree, run the reset there. Before starting work
in a worktree, check `git merge-base --is-ancestor origin/tandem HEAD`; if it
fails, rebase the work onto `origin/tandem` and update the local branch.

## Retiring the fork

Retire once upstream ships equivalents for the carried PRs and the Tandem-only
features Tandem still needs, including interactive subagent sessions. #15043,
#23331 and #25096 are still open; #12716, #14472 and #14797 were closed unmerged by
the stale bot and would need reopening (or an upstream equivalent):

    tandem acp upstream omp --constraint '^<version>'
