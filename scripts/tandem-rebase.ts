#!/usr/bin/env bun
/**
 * Tandem fork rebase (not for upstream).
 *
 * Rebases the fork branch onto the newest upstream release tag, verifies it
 * (TS check, focused tests, pack), records the new baseline in
 * tandem-fork.json and FORK.md, and optionally pushes. Run from the repo root
 * on the fork branch with a clean tree.
 *
 *   bun scripts/tandem-rebase.ts [--version X.Y.Z] [--push] [--sync]
 *   bun scripts/tandem-rebase.ts --resume [--push] [--sync]
 *
 * --resume verifies and commits after someone (a person or an AI agent)
 * finished a rebase this script stopped on. The script never resolves
 * conflicts or fixes failures itself. Without --resume, a `tandem-wip/v<ver>`
 * branch a failed run saved is verified in place of a fresh rebase, unless
 * the fork branch gained commits since. Focused tests that fail are re-run
 * once; a test that passes the second time is reported as flaky.
 *
 * Exit codes (also written as `status=` to $GITHUB_OUTPUT when set):
 *   0  up-to-date | rebased
 *   1  error      (bad state or arguments, network, git failure)
 *   10 conflict   (rebase stopped; tree left mid-rebase)
 *   11 check-failed (changelog edits, install, natives fetch, check:ts, or pack)
 *   12 tests-failed (focused tests outside the known-failures list)
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { $ } from "bun";

const STATUS_CODES = {
	"up-to-date": 0,
	rebased: 0,
	error: 1,
	conflict: 10,
	"check-failed": 11,
	"tests-failed": 12,
} as const;
type Status = keyof typeof STATUS_CODES;

interface ForkManifest {
	schema: number;
	upstreamPackage: string;
	upstreamVersion: string;
	upstreamRepo: string;
	packageDir: string;
	buildScript: string;
	[key: string]: unknown;
}

class Stop extends Error {
	constructor(
		readonly status: Status,
		message: string,
	) {
		super(message);
	}
}

const { values: args } = parseArgs({
	options: {
		version: { type: "string" },
		resume: { type: "boolean", default: false },
		push: { type: "boolean", default: false },
		sync: { type: "boolean", default: false },
		branch: { type: "string", default: "tandem" },
		remote: { type: "string", default: "origin" },
		"upstream-remote": { type: "string", default: "upstream" },
		"known-failures": { type: "string" },
	},
	strict: true,
});

const root = (await $`git rev-parse --show-toplevel`.text()).trim();
const knownFailuresPath = args["known-failures"] ?? path.join(import.meta.dir, "tandem-known-failures.txt");
const manifestPath = path.join(root, "tandem-fork.json");
const env = { ...process.env, GIT_EDITOR: "true" };

function log(message: string): void {
	console.log(`tandem-rebase: ${message}`);
}

async function output(entries: Record<string, string>): Promise<void> {
	const file = process.env.GITHUB_OUTPUT;
	if (!file) return;
	const lines = Object.entries(entries).map(([key, value]) => `${key}=${value}\n`);
	await fs.appendFile(file, lines.join(""));
}

async function git(...argv: string[]): Promise<string> {
	const result = await $`git ${argv}`.cwd(root).env(env).quiet().nothrow();
	if (result.exitCode !== 0) {
		throw new Stop("error", `git ${argv.join(" ")} failed:\n${result.stderr.toString()}${result.stdout.toString()}`);
	}
	return result.stdout.toString().trim();
}

async function gitOk(...argv: string[]): Promise<boolean> {
	return (await $`git ${argv}`.cwd(root).env(env).quiet().nothrow()).exitCode === 0;
}

/** Runs a verification step with inherited output; a failure stops with `status`. */
async function step(status: Status, label: string, argv: string[], cwd = root): Promise<void> {
	log(label);
	const started = performance.now();
	const proc = Bun.spawn(argv, { cwd, env, stdout: "inherit", stderr: "inherit" });
	const code = await proc.exited;
	const secs = ((performance.now() - started) / 1000).toFixed(0);
	if (code !== 0) throw new Stop(status, `${label} failed (exit ${code}, ${secs}s)`);
	log(`${label} ok (${secs}s)`);
}

async function rebaseInProgress(): Promise<boolean> {
	for (const dir of ["rebase-merge", "rebase-apply"]) {
		const gitPath = await git("rev-parse", "--git-path", dir);
		try {
			await fs.stat(path.resolve(root, gitPath));
			return true;
		} catch {}
	}
	return false;
}

async function latestUpstreamVersion(pkg: string): Promise<string> {
	const res = await fetch(`https://registry.npmjs.org/${pkg}/latest`);
	if (!res.ok) throw new Stop("error", `npm registry answered ${res.status} for ${pkg}`);
	const { version } = (await res.json()) as { version: string };
	return version;
}

async function fetchTag(upstream: string, tag: string): Promise<void> {
	await git("fetch", "--quiet", "--no-tags", upstream, `+refs/tags/${tag}:refs/tags/${tag}`);
}

async function ensureUpstreamRemote(url: string): Promise<string> {
	const name = args["upstream-remote"];
	if (!(await gitOk("remote", "get-url", name))) await git("remote", "add", name, url);
	return name;
}

/** Test files the fork adds or changes relative to the release tag, grouped by package dir. */
async function focusedTests(baseTag: string): Promise<Map<string, string[]>> {
	const changed = (await git("diff", "--name-only", "--diff-filter=AMR", baseTag, "HEAD", "--", "*.test.ts"))
		.split("\n")
		.filter(Boolean);
	const byPackage = new Map<string, string[]>();
	for (const file of changed) {
		const match = /^(packages\/[^/]+)\/(.+)$/.exec(file);
		if (!match) continue;
		const [, pkgDir, rel] = match;
		const list = byPackage.get(pkgDir) ?? [];
		list.push(rel);
		byPackage.set(pkgDir, list);
	}
	return byPackage;
}

function decodeXml(text: string): string {
	return text
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&apos;", "'")
		.replaceAll("&#10;", "\n")
		.replaceAll("&amp;", "&");
}

/**
 * Failed test ids (`<file> > <describe> > ... > <name>`) from a bun JUnit
 * report. Bun's classname lists describes innermost-first.
 */
function junitFailures(xml: string, pkgDir: string): string[] {
	const failures: string[] = [];
	const testcase = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
	for (const [, attrs, body] of xml.matchAll(testcase)) {
		if (!body || !/<(failure|error)\b/.test(body)) continue;
		const attr = (name: string) => decodeXml(new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? "");
		const scopes = attr("classname").split(" > ").filter(Boolean).reverse();
		failures.push([`${pkgDir}/${attr("file")}`, ...scopes, attr("name")].join(" > "));
	}
	return failures;
}

async function readKnownFailures(): Promise<Set<string>> {
	try {
		const text = await Bun.file(knownFailuresPath).text();
		return new Set(
			text
				.split("\n")
				.map(line => line.trim())
				.filter(line => line && !line.startsWith("#")),
		);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return new Set();
		throw err;
	}
}

/** Per-test timeout for focused tests; bun's 5s default flakes on loaded CI runners. */
const TEST_TIMEOUT_MS = 15_000;

/** Runs `files` in `pkgDir` and returns the failed test ids from its JUnit report. */
async function runTests(pkgDir: string, files: string[], report: string): Promise<string[]> {
	const proc = Bun.spawn(
		["bun", "test", `--timeout=${TEST_TIMEOUT_MS}`, "--reporter=junit", `--reporter-outfile=${report}`, ...files],
		{ cwd: path.join(root, pkgDir), env, stdout: "inherit", stderr: "inherit" },
	);
	const code = await proc.exited;
	let xml: string;
	try {
		xml = await Bun.file(report).text();
	} catch {
		throw new Stop("tests-failed", `bun test in ${pkgDir} exited ${code} without a report`);
	}
	const failed = junitFailures(xml, pkgDir);
	if (code !== 0 && failed.length === 0) {
		throw new Stop("tests-failed", `bun test in ${pkgDir} exited ${code} with no failed test in its report`);
	}
	return failed;
}

/**
 * Runs the focused tests. Files with unexpected failures run once more; a test
 * that passes on the retry is reported as flaky, not as a failure.
 */
async function runFocusedTests(baseTag: string): Promise<void> {
	const groups = await focusedTests(baseTag);
	const known = await readKnownFailures();
	const reportDir = await fs.mkdtemp(path.join(os.tmpdir(), "tandem-tests-"));
	const unexpected: string[] = [];
	try {
		for (const [pkgDir, files] of groups) {
			const name = path.basename(pkgDir);
			log(`bun test in ${pkgDir}: ${files.length} file(s)`);
			const failed: string[] = [];
			for (const id of await runTests(pkgDir, files, path.join(reportDir, `${name}.xml`))) {
				if (known.has(id)) log(`known failure: ${id}`);
				else failed.push(id);
			}
			if (failed.length === 0) continue;
			const prefix = `${pkgDir}/`;
			const retryFiles = [...new Set(failed.map(id => id.slice(prefix.length, id.indexOf(" > "))))];
			log(`retrying ${retryFiles.length} file(s) in ${pkgDir} after ${failed.length} failure(s)`);
			const again = new Set(await runTests(pkgDir, retryFiles, path.join(reportDir, `${name}-retry.xml`)));
			for (const id of failed) {
				if (again.has(id)) unexpected.push(id);
				else {
					log(`flaky (passed on retry): ${id}`);
					if (process.env.GITHUB_ACTIONS) console.log(`::warning::flaky test passed on retry: ${id}`);
				}
			}
		}
	} finally {
		await fs.rm(reportDir, { recursive: true, force: true });
	}
	if (unexpected.length > 0) {
		throw new Stop("tests-failed", `unexpected test failures:\n${unexpected.map(id => `  ${id}`).join("\n")}`);
	}
	log("focused tests ok");
}

/** Branch the workflow saves an unfinished rebase onto `version` to. */
function wipBranch(version: string): string {
	return `tandem-wip/v${version}`;
}

/**
 * Fetches `tandem-wip/v<version>` and returns its sha when it can stand in for
 * the rebase: it sits on `tag` and still carries every commit of the fork
 * branch (matched by subject, since a rebase rewrites shas). A fork commit
 * missing from it means the branch moved after the wip was saved, so the wip
 * is stale and the rebase starts over.
 */
async function usableWip(
	remote: string,
	branch: string,
	version: string,
	tag: string,
	oldTag: string,
): Promise<string | undefined> {
	const wip = wipBranch(version);
	const ref = `refs/remotes/${remote}/${wip}`;
	if (!(await gitOk("fetch", "--quiet", "--no-tags", remote, `+refs/heads/${wip}:${ref}`))) return undefined;
	if (!(await gitOk("merge-base", "--is-ancestor", tag, ref))) {
		log(`ignoring ${wip}: not based on ${tag}`);
		return undefined;
	}
	const subjects = async (range: string) =>
		new Set((await git("log", "--no-merges", "--format=%s", range)).split("\n").filter(Boolean));
	const carried = await subjects(`${oldTag}..refs/remotes/${remote}/${branch}`);
	const saved = await subjects(`${tag}..${ref}`);
	const missing = [...carried].filter(subject => !subject.startsWith("tandem-fork: ") && !saved.has(subject));
	if (missing.length > 0) {
		log(`ignoring stale ${wip}; it lacks ${missing.length} fork commit(s), e.g. "${missing[0]}"`);
		return undefined;
	}
	return git("rev-parse", ref);
}

/**
 * Stops when the fork edits a package changelog. Upstream archives old releases
 * out of those files, and a rebase keeps the archived text as a fork change.
 */
async function assertUpstreamChangelogs(baseTag: string): Promise<void> {
	const changelogs = ":(glob)packages/*/CHANGELOG.md";
	const edited = await git("diff", "--name-only", baseTag, "HEAD", "--", changelogs);
	if (!edited) return;
	const commits = await git("log", "--reverse", "--format=%h %s", `${baseTag}..HEAD`, "--", changelogs);
	throw new Stop(
		"check-failed",
		`package changelogs must match ${baseTag}; describe fork changes in FORK.md instead:\n${edited}\nedited by:\n${commits}`,
	);
}

async function verify(manifest: ForkManifest, baseTag: string): Promise<void> {
	await assertUpstreamChangelogs(baseTag);
	const pkgDir = path.join(root, manifest.packageDir);
	await step("check-failed", "bun install", ["bun", "install", "--frozen-lockfile"]);
	await step("check-failed", `bun run ${manifest.buildScript}`, ["bun", "run", manifest.buildScript], pkgDir);
	// check:ts only: the fork carries no Rust, so check:rs is wasted time.
	await step("check-failed", "bun run check:ts", ["bun", "run", "check:ts"]);
	await runFocusedTests(baseTag);
	// Tandem installs the fork with `bun pm pack`; a tip that cannot pack is never adopted.
	const packDir = await fs.mkdtemp(path.join(os.tmpdir(), "tandem-pack-"));
	try {
		await step("check-failed", "bun pm pack", ["bun", "pm", "pack", "--destination", packDir, "--quiet"], pkgDir);
	} finally {
		await fs.rm(packDir, { recursive: true, force: true });
	}
	// Verification must not leave edits behind (gen:prompts, formatters, lockfile).
	const dirty = await git("status", "--porcelain", "--untracked-files=no");
	if (dirty) throw new Stop("check-failed", `verification modified tracked files:\n${dirty}`);
}

/** Files the `tandem-fork: <ver>` bookkeeping commit owns. */
const BOOKKEEPING = ["tandem-fork.json", "FORK.md", "FORK-HISTORY.md", "scripts/tandem-known-failures.txt"];

/**
 * Records the new baseline (manifest version, FORK.md's baseline bullet) in
 * the single `tandem-fork: <ver>` bookkeeping commit, so the history does not
 * grow one commit per release. Bookkeeping-only commits stacked on it since
 * (e.g. a FORK-HISTORY.md note) are folded in as well.
 */
async function commitBaseline(manifest: ForkManifest, version: string, tag: string, clean: boolean): Promise<void> {
	manifest.upstreamVersion = version;
	await Bun.write(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

	const sha = (await git("rev-parse", "--short=10", `${tag}^{commit}`)).trim();
	const forkMd = path.join(root, "FORK.md");
	const text = await Bun.file(forkMd).text();
	const baseline = /- Baseline: `upstream` at `[0-9a-f]+` \(the [^)]* release commit, tag\s+`v[^`]+`\)/;
	if (!baseline.test(text)) throw new Stop("error", "FORK.md has no `- Baseline:` bullet to update");
	await Bun.write(
		forkMd,
		text.replace(
			baseline,
			`- Baseline: \`upstream\` at \`${sha}\` (the ${version} release commit, tag\n  \`${tag}\`)`,
		),
	);

	const files = ["tandem-fork.json", "FORK.md"];
	if (clean) {
		const history = path.join(root, "FORK-HISTORY.md");
		const prior = await Bun.file(history).text();
		await Bun.write(history, `${prior.trimEnd()}\n\n${version} rebased cleanly with no conflicts.\n`);
		files.push("FORK-HISTORY.md");
	}
	await git("add", "--", ...files);
	const subject = `tandem-fork: ${version}`;
	// A rerun after the baseline commit (e.g. a failed push) has nothing to record.
	if ((await gitOk("diff", "--cached", "--quiet")) && (await git("log", "-1", "--format=%s")) === subject) {
		log(`baseline already records ${version}`);
		return;
	}
	const previous = await git("log", "-1", "--format=%H", "--grep=^tandem-fork: ", `${tag}..HEAD`);
	if (previous) {
		const touched = (await git("diff", "--name-only", previous, "HEAD")).split("\n").filter(Boolean);
		const foreign = touched.filter(file => !BOOKKEEPING.includes(file));
		if (foreign.length === 0) {
			await git("reset", "--soft", `${previous}^`);
		} else {
			log(`not folding into ${previous.slice(0, 10)}: later commits touch ${foreign.join(", ")}`);
		}
	}
	await git("commit", "--quiet", "--allow-empty", "-m", subject);
	log(`committed ${subject}`);
}

async function main(): Promise<Status> {
	const manifest = (await Bun.file(manifestPath).json()) as ForkManifest;
	const upstream = await ensureUpstreamRemote(manifest.upstreamRepo);
	const branch = args.branch;
	const remote = args.remote;

	let version: string;
	let tag: string;
	let clean: boolean;
	if (args.resume) {
		if (await rebaseInProgress()) throw new Stop("conflict", "a rebase is still in progress; finish it first");
		const dirty = await git("status", "--porcelain", "--untracked-files=no");
		if (dirty) throw new Stop("error", `tracked files are modified; commit them first:\n${dirty}`);
		// The manifest still names the old version until commitBaseline runs.
		version = args.version ?? (await latestUpstreamVersion(manifest.upstreamPackage));
		tag = `v${version}`;
		await fetchTag(upstream, tag);
		if (!(await gitOk("merge-base", "--is-ancestor", tag, "HEAD"))) {
			throw new Stop("error", `HEAD is not based on ${tag}; the rebase is not finished`);
		}
		clean = false;
	} else {
		version = args.version ?? (await latestUpstreamVersion(manifest.upstreamPackage));
		await output({ version, "old-version": manifest.upstreamVersion });
		if (version === manifest.upstreamVersion) {
			log(`already on ${version}`);
			return "up-to-date";
		}
		if (Bun.semver.order(version, manifest.upstreamVersion) < 0) {
			throw new Stop("error", `${version} is older than the current baseline ${manifest.upstreamVersion}`);
		}
		if (await rebaseInProgress()) throw new Stop("error", "a rebase is already in progress");
		const dirty = await git("status", "--porcelain", "--untracked-files=no");
		if (dirty) throw new Stop("error", `tracked files are modified:\n${dirty}`);

		tag = `v${version}`;
		const oldTag = `v${manifest.upstreamVersion}`;
		await fetchTag(upstream, tag);
		await fetchTag(upstream, oldTag);
		if (!(await gitOk("merge-base", "--is-ancestor", oldTag, "HEAD"))) {
			throw new Stop("error", `HEAD is not based on ${oldTag} (tandem-fork.json upstreamVersion)`);
		}
		// A failed run saved its finished rebase; verify that instead of redoing it.
		const wip = await usableWip(remote, branch, version, tag, oldTag);
		if (wip) {
			log(`resuming from ${wipBranch(version)} at ${wip.slice(0, 10)} instead of rebasing`);
			await git("reset", "--quiet", "--hard", wip);
			clean = false;
		} else {
			log(`rebasing onto ${tag} (from ${oldTag})`);
			const result = await $`git rebase --onto ${tag} ${oldTag}`.cwd(root).env(env).quiet().nothrow();
			if (result.exitCode !== 0) {
				if (!(await rebaseInProgress())) {
					throw new Stop("error", `git rebase failed:\n${result.stderr.toString()}`);
				}
				const stopped = await git("log", "-1", "--format=%h %s", "REBASE_HEAD").catch(() => "unknown commit");
				const conflicted = await git("diff", "--name-only", "--diff-filter=U");
				throw new Stop("conflict", `rebase onto ${tag} stopped at ${stopped}; conflicted files:\n${conflicted}`);
			}
			clean = true;
		}
	}
	await output({ version });

	await verify(manifest, tag);
	await commitBaseline(manifest, version, tag, clean);

	if (args.push) {
		// Lease on the tip the branch was rebased from (not re-fetched), so a
		// rebase someone else published meanwhile is never overwritten.
		const lease = await git("rev-parse", `refs/remotes/${remote}/${branch}`);
		await git("push", `--force-with-lease=refs/heads/${branch}:${lease}`, remote, `HEAD:refs/heads/${branch}`);
		log(`pushed ${await git("rev-parse", "--short=10", "HEAD")} to ${remote}/${branch}`);
		// The saved work is in the branch now.
		if (await gitOk("push", "--quiet", remote, "--delete", wipBranch(version)))
			log(`deleted ${remote}/${wipBranch(version)}`);
	}
	if (args.sync) await step("error", "tandem acp sync omp", ["tandem", "acp", "sync", "omp"]);
	return "rebased";
}

let status: Status;
try {
	status = await main();
} catch (err) {
	if (!(err instanceof Stop)) throw err;
	status = err.status;
	console.error(`tandem-rebase: ${status}: ${err.message}`);
}
await output({ status });
process.exit(STATUS_CODES[status]);
