# Finish the Tandem fork rebase

You are running unattended in GitHub Actions on a checkout of
`aiguy110/oh-my-pi`, branch `tandem`: Tandem's fork of
`@oh-my-pi/pi-coding-agent` (upstream `can1357/oh-my-pi`). The fork carries
unmerged upstream ACP pull requests plus a few Tandem-only commits; `FORK.md`
lists them. Read `FORK.md` and the tail of `FORK-HISTORY.md` first.

`scripts/tandem-rebase.ts` tried to rebase the branch onto the new upstream
release tag and stopped. The run details at the end of this prompt say where it
stopped and why. If its output says it resumed from a `tandem-wip/v<version>`
branch, an earlier run already finished the rebase; start from the failure it
reports. Nobody will answer questions. Finish the job or leave a clear
failure.

## What done means

1. No rebase is in progress, and `HEAD` is the carried commits replayed onto
   tag `v<version>`, in their original order.
2. Every carried change still does what its commit says, adapted to upstream's
   new code. Keep upstream's structure and fit the fork's change into it. If
   upstream now implements a carried change itself, drop the fork's
   duplicate, not upstream's version.
3. `FORK-HISTORY.md` has a new paragraph at the end, in the style of the
   existing ones. It says what upstream changed under the carried commits and
   how each conflict or failure was resolved, naming files and symbols. If
   upstream covers a carried PR now, also update the tables in `FORK.md`.
   Commit it as `docs(tandem): note the <version> rebase`.
4. The tree is clean: no modified tracked files.

Do not run `--resume`, push, or edit `tandem-fork.json` or the FORK.md
Baseline bullet. The workflow runs
`bun scripts/tandem-rebase.ts --resume --version <version> --push` after you
exit, and that step verifies, records the baseline and pushes.

## How

- On a conflict, resolve each file, `git add` it, then
  `GIT_EDITOR=true git rebase --continue`. Repeat until the rebase finishes.
  Never use `git rebase --skip` or `--abort`, and never drop a carried
  commit, unless upstream fully implements it now. Explain that in
  `FORK-HISTORY.md`.
- Fold a fix into the carried commit it belongs to; that is how the fork
  history is kept. Use `git commit --fixup=<sha>` and then
  `GIT_SEQUENCE_EDITOR=true git rebase -i --autosquash v<version>`. A fix that
  needs a new commit has to say so in `FORK-HISTORY.md`.
- `packages/*/CHANGELOG.md` must match the tag exactly. On a conflict there,
  take the tag's version (`git checkout v<version> -- <file>`). If the script
  stops because a commit edits one, remove the edit from that commit and make
  sure `FORK.md` describes the change.
- To verify, use the same steps `--resume` will run:
  `bun install --frozen-lockfile`;
  `(cd packages/coding-agent && bun run tandem:build)`; `bun run check:ts`;
  then the focused tests, which are the `*.test.ts` files the fork changes
  against the tag. List them with
  `git diff --name-only --diff-filter=AMR v<version> HEAD -- '*.test.ts'` and
  run `bun test --timeout=15000 <files>` from each package directory. The
  script re-runs failing files once and accepts a test that passes the second
  time, so do not chase a failure that does not reproduce. Never run
  `bun check` (it includes Rust) or the full suite.
- A focused test that also fails on plain upstream is not the fork's problem.
  Prove it before claiming it: check out `v<version>` in a scratch worktree,
  run install and `tandem:build` there, and run the same test. Then add its id
  to `scripts/tandem-known-failures.txt` and commit. Ids look like
  `packages/coding-agent/test/foo.test.ts > describe > test name`; the
  script's failure output prints them in this format.
- The repo's `AGENTS.md` coding rules apply to everything you write.

## If you cannot finish

Stop and leave the repo as it is. The workflow uploads the logs and reports
failure, and a person picks it up. Before you stop, print what you tried and
where it broke.
