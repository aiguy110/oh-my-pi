# Tandem fork of oh-my-pi

Tandem installs `@oh-my-pi/pi-coding-agent` (ACP agent id `omp`) from this
branch (`tandem` on https://github.com/aiguy110/oh-my-pi) to carry upstream ACP
PRs that are not merged yet.

- Baseline: `upstream` at `4d358eb90b` (the 19.4.1 release commit, tag
  `v19.4.1`), so the published 19.4.1 natives addon matches the tree.
- Package name is unchanged (`@oh-my-pi/pi-coding-agent`); the entry point is
  `packages/coding-agent/src/cli.ts`.

## Carried changes

| Upstream PR | What it adds |
| --- | --- |
| [#12716](https://github.com/can1357/oh-my-pi/pull/12716) | ACP `usage_update` after each assistant message and compaction |
| [#14472](https://github.com/can1357/oh-my-pi/pull/14472) | ACP `allow_always` bash grants keyed on the exact command bytes plus cwd |
| [#14797](https://github.com/can1357/oh-my-pi/pull/14797) | Restore MCP tool routes before the first resumed ACP prompt |
| [#15043](https://github.com/can1357/oh-my-pi/pull/15043) | Subagents exposed as ACP subagent sessions (`subagent_update`, `session_message`) |
| [#21517](https://github.com/can1357/oh-my-pi/pull/21517) | Tool-call intent labels on ACP `tool_call` updates as `_meta.intent` |

Tandem-only commits (never upstream):

- `chore(tandem): record carried ACP PRs in Unreleased changelogs`
- `fix(acp): settle the prompt after async follow-ups drain off the event chain`
  and `test(acp): expect per-command allow_always grants with pattern policies`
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
  and `.github/tandem-rebase-agent.md` (see Rebasing below).

## Upstream coverage

As of 19.4.1 none of the carried PRs is merged and upstream has no equivalent
ACP changes. #15043 and #21517 are still open; #12716, #14472 and #14797 were closed
unmerged by upstream's stale bot (branches kept). Per-release notes on what
each upstream release changed under the carried commits, and how conflicts
were resolved, are in `FORK-HISTORY.md`.

## Rebasing

Rebase onto the upstream release **tag** `v<version>` (the version npm
publishes), never `upstream/main`: `tandem:build` downloads the published
`pi-natives` addon for the workspace version, which only matches the tree at
the tag.

    bun scripts/tandem-rebase.ts [--version X.Y.Z] [--push] [--sync]

The script reads the current baseline from `tandem-fork.json`, runs
`git rebase --onto v<new> v<old>`, then verifies: `bun install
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
`tandem-fork: <ver>`. Fix a carried change by folding the fix into its commit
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
`--resume`. Setup (secrets and variables) is documented at the top of the
workflow.

18.15.0 and later require Bun >= 1.4.4 at startup (`cli.ts`); run the tests and
the ACP server with Tandem's Bun (`~/.tandem/bun/bun`), not an older system Bun.

## Retiring the fork

Retire once all four PRs (or equivalents) ship in a release. #15043 is the
only one still open; #12716, #14472 and #14797 were closed unmerged by the
stale bot and would need reopening (or an upstream equivalent):

    tandem acp upstream omp --constraint '^<version>'
