// `bugfork pr`: opens a pull request from a fork's diff, only when exactly that diff passed verify. It runs where
// the person's git and gh logins are, never in a fork. The diff came out of a machine an agent worked in, so it is
// treated as untrusted: nothing of it or of the checkout is executed, and what gets committed is checked again.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { CapsuleRecord } from "@bugfork/contract";
import type { AnswerCheck } from "./answer.ts";
import { CAPSULE_ID } from "./store.ts";

export interface VerifiedDiff {
  machineId: string;
  patch: string;
  verifiedAt: string;
  status: number;
  /** Set when the person told verify which status to expect. */
  expectStatus?: number;
  /** How its answer compared with a working copy's. "different" passed only because of --accept-answer. */
  answer?: AnswerCheck["result"];
  /** Other values that failed in production and that this fix does not help. */
  stillFail?: string[];
}

export interface PullRequestInput {
  record: CapsuleRecord;
  verified: VerifiedDiff;
  /** The developer's clone of the app. */
  repo: string;
  /** Where the image's /app lives in that repository. */
  path?: string;
  base?: string;
  exclude?: string[];
  allowCi?: boolean;
  dryRun?: boolean;
  /** Where git and gh are. */
  bin?: { git?: string; gh?: string };
}

export interface PullRequest {
  branch: string;
  base: string;
  files: string[];
  leftOut: { path: string; why: "excluded" | "not in the recorded commit" }[];
  title: string;
  body: string;
  stat: string;
  warnings: string[];
  url?: string;
}

function run(program: string, args: string[], cwd: string, input?: string): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" };
  // Set inside git hooks and some tools: they would point every call at another repository or index.
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[name];
  return new Promise((done, fail) => {
    const child = execFile(program, args, { cwd, env, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? fail(new Error((stderr || error.message).trim().slice(0, 500))) : done(stdout));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
}

/** No hooks: the patch could have edited one. No fsmonitor: it is a program named by config. */
const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.protectHFS=true", "-c", "core.protectNTFS=true"];

const CI = /(^|\/)(\.github\/(workflows|actions)(\/|$)|\.circleci(\/|$)|\.buildkite(\/|$)|(\.gitlab-ci\.yml|jenkinsfile|bitbucket-pipelines\.yml|\.travis\.yml)$|azure-pipelines[^/]*)/i;

function refusePath(path: string): void {
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.toLowerCase() === ".git")) throw new Error(`refused: unsafe path ${JSON.stringify(path)}`);
  if (/^\.git(attributes|modules)$/i.test(parts.at(-1)!)) throw new Error(`refused: the diff changes ${JSON.stringify(path)}`);
}

function refuseMode(mode: string, path: string): void {
  if (mode === "120000") throw new Error(`refused: ${JSON.stringify(path)} is a symlink`);
  if (mode === "160000") throw new Error(`refused: ${JSON.stringify(path)} is a submodule`);
}

/** `*` and `?` stay within one directory, `**` does not; a directory name covers everything in it. */
function glob(pattern: string): RegExp {
  const source = pattern.replace(/\/+$/, "").replace(/\*\*|\*|\?|[.+^${}()|[\]\\]/g, (t) => (t === "**" ? ".*" : t === "*" ? "[^/]*" : t === "?" ? "[^/]" : `\\${t}`));
  return new RegExp(`^${source}(/.*)?$`);
}

// ---- text ----

const printable = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, " ").trim();
/** A code span: no mentions, links, HTML or closing keywords can come out of a value. */
const code = (value: string) => `\`${printable(value).replace(/`/g, "'").slice(0, 300) || "?"}\``;

/** Without registry addresses: a pull request can be public, and those name the operator's private hosts. */
const withoutRegistry = (value: string) => value.replace(/(?<![\w./-])(?:localhost(?::\d+)?|\[[\da-f:]+\](?::\d+)?|[\w-]+(?:\.[\w-]+)*:\d+|[\w-]+(?:\.[\w-]+)+)\/(?=[\w])/gi, "");

/** The title is the commit message too, where "@name", "#1" and "GH-1" act on GitHub. */
export function titleFor(record: CapsuleRecord): string {
  const { error, trigger } = record.bundle;
  return printable(`Fix ${error.name} in ${trigger.method} ${trigger.path}`)
    .replace(/[^\p{L}\p{N} _./:{}()[\]-]/gu, "")
    .replace(/:\/\//g, " ")
    .replace(/\bGH-(?=\d)/gi, "GH ")
    .slice(0, 100);
}

function verdict(record: CapsuleRecord): string | undefined {
  const needs = record.needs;
  if (!needs) return undefined;
  if (needs.verdict === "history") return "Control runs: the error needs the earlier requests.";
  if (needs.verdict === "not-isolated") return "Control runs did not single out what the error depends on.";
  const dev = needs.controls.find((c) => c.name === "dev-environment");
  return dev && !dev.reproduced
    ? "Control runs: the error needs production's environment; it did not appear in the developer's."
    : "Control runs: the error depends on production's environment.";
}

const ANSWER: Record<AnswerCheck["result"], string> = {
  same: "The answer is the one that a working copy gives to the same request.",
  different: "**The answer is not the one that a working copy gives. Whoever ran verify accepted that with `--accept-answer`.**",
  "not-compared": "The answer itself was not compared with a working copy's: check that it is right.",
};

function bodyFor(record: CapsuleRecord, verified: VerifiedDiff, leftOut: PullRequest["leftOut"]): string {
  const { error, trigger, trail } = record.bundle;
  const matched = record.matched;
  const needs = verdict(record);
  return [
    `Bugfork reproduced ${code(error.name)} on ${code(`${trigger.method} ${trigger.path}`)} in a VM rebuilt from a redacted bundle (capsule ${code(record.id)}, same fingerprint ${code(error.fingerprint)}).`,
    ...(matched ? [`The VM ran image ${code(withoutRegistry(matched.image))} with ${matched.cpus} CPUs and ${matched.memoryMiB} MiB.`, ...(matched.notes ?? []).map((n) => `- ${code(withoutRegistry(n))}`)] : []),
    ...(needs ? [needs] : []),
    "",
    "## What verify checked",
    "",
    `The app was restarted on the changed code, the captured state was seeded again, and ${trail.length} earlier request${trail.length === 1 ? "" : "s"} and the failing request were replayed. It answered HTTP ${Number(verified.status)}${verified.expectStatus ? " (the status verify was told to expect)" : ""} without the original error, at ${code(verified.verifiedAt)}.`,
    ...(verified.answer ? [ANSWER[verified.answer]] : []),
    ...(verified.stillFail?.length ? ["", `**This fix is not complete.** The same request still fails with ${verified.stillFail.length} other value${verified.stillFail.length === 1 ? "" : "s"} that failed in production: ${verified.stillFail.slice(0, 20).map(code).join(", ")}${verified.stillFail.length > 20 ? " and more" : ""}.`] : []),
    ...(leftOut.length
      ? ["", "## Left out", "", "Verify ran with these changes too. This branch without them was not run.", "", ...leftOut.map((f) => `- ${code(f.path)} (${f.why})`)]
      : []),
    "",
    "Review it before you merge. Bugfork does not merge.",
    "",
  ].join("\n");
}

// ---- the pull request ----

export async function openPullRequest(input: PullRequestInput): Promise<PullRequest> {
  const { record, verified, dryRun = false } = input;
  const git = (cwd: string, args: string[], stdin?: string) => run(input.bin?.git ?? "git", [...SAFE, ...args], cwd, stdin);
  const repo = resolve(input.repo);

  if (!CAPSULE_ID.test(record.id)) throw new Error("refused: not a capsule id");
  const wanted = record.bundle.app.commit;
  if (!/^[0-9a-f]{7,40}$/i.test(wanted)) throw new Error(`the capsule names no git commit (${JSON.stringify(wanted)})`);
  await git(repo, ["rev-parse", "--git-dir"]).catch(() => {
    throw new Error(`${repo} is not a git repository: pass --repo`);
  });
  const commit = (await git(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${wanted}^{commit}`]).catch(() => "")).trim();
  if (!commit.startsWith(wanted.toLowerCase())) throw new Error(`commit ${wanted} is not in ${repo}: fetch it, or pass --repo`);

  const directory = (input.path ?? "").replace(/^(\.\/)+|\/+$/g, "");
  if (directory && directory !== ".") refusePath(directory);
  const prefix = directory && directory !== "." ? `${directory}/` : "";

  const branch = `bugfork/${record.id}`;
  const local = await git(repo, ["for-each-ref", "--format=%(refname)", `refs/heads/${branch}`]);
  if (local.trim()) throw new Error(`branch ${branch} exists already`);
  const base = input.base ?? /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(await git(repo, ["ls-remote", "--symref", "origin", "HEAD"]))?.[1];
  if (!base) throw new Error("cannot tell the default branch of origin: pass --base");
  const remote = await git(repo, ["ls-remote", "origin", `refs/heads/${branch}`, `refs/heads/${base}`]);
  const heads = new Map(remote.split("\n").filter(Boolean).map((line) => line.split("\t").reverse() as [string, string]));
  if (heads.has(`refs/heads/${branch}`)) throw new Error(`branch ${branch} exists already on origin`);
  const baseHead = heads.get(`refs/heads/${base}`);
  if (!baseHead) throw new Error(`origin has no branch ${base}`);
  const warnings: string[] = [];
  await git(repo, ["merge-base", "--is-ancestor", commit, baseHead]).catch(() => {
    warnings.push(`could not confirm that commit ${wanted} is on ${base}: check the pull request for commits that are not part of the fix`);
  });

  const patch = verified.patch.endsWith("\n") ? verified.patch : `${verified.patch}\n`;
  if (!patch.startsWith("diff --git ")) throw new Error("refused: not a git diff");

  const scratch = await mkdtemp(join(tmpdir(), "bugfork-pr-"));
  const tree = join(scratch, "tree");
  try {
    await git(repo, ["worktree", "add", "--quiet", "--detach", tree, commit]);
    const excluded = (input.exclude ?? []).map(glob);
    const leftOut: PullRequest["leftOut"] = [];
    const kept: string[] = [];
    const files: string[] = [];
    // One file each. Content lines of a diff start with " ", "+" or "-", so only a header can match.
    for (const section of patch.split(/^(?=diff --git )/m)) {
      const listed = (await git(tree, ["apply", "--numstat", "-z", "-"], section)).split("\0").filter(Boolean);
      if (listed.length !== 1) throw new Error("refused: the diff is not one change per file");
      const path = listed[0]!.split("\t").slice(2).join("\t");
      refusePathInside(path);
      const full = prefix + path;
      if (excluded.some((e) => e.test(path))) {
        leftOut.push({ path: full, why: "excluded" });
        continue;
      }
      if (!/^new file mode /m.test(section) && !(await git(tree, ["cat-file", "-e", `${commit}:${full}`]).then(() => true, () => false))) {
        leftOut.push({ path: full, why: "not in the recorded commit" });
        continue;
      }
      refusePath(full);
      if (/^(rename|copy) (from|to) /m.test(section)) throw new Error(`refused: ${JSON.stringify(full)} is renamed or copied`);
      for (const [, mode] of section.matchAll(/^(?:new file mode|deleted file mode|old mode|new mode|index \S+) (\d{6})$/gm)) refuseMode(mode!, full);
      // The diff is read as text on its way here, which replaces bytes that are not UTF-8.
      if (/^\+.*\ufffd/m.test(section)) throw new Error(`refused: ${JSON.stringify(full)} holds bytes that are not UTF-8 text`);
      kept.push(section);
      files.push(full);
    }
    if (!kept.length) throw new Error("nothing left to commit: every file was left out");

    await git(tree, ["apply", "--index", "--whitespace=nowarn", ...(prefix ? [`--directory=${directory}`] : []), "-"], kept.join(""));
    // What git staged is what counts, whatever the patch looked like.
    const staged = (await git(tree, ["diff", "--cached", "--raw", "-z", "--no-renames", commit])).split("\0").filter(Boolean);
    for (let i = 0; i < staged.length; i += 2) {
      const [before, after] = staged[i]!.slice(1).split(" ");
      const path = staged[i + 1]!;
      refusePath(path);
      refuseMode(before!, path);
      refuseMode(after!, path);
      if (!files.includes(path)) throw new Error(`refused: the patch also changed ${JSON.stringify(path)}`);
    }
    const ci = files.filter((f) => CI.test(f));
    if (ci.length && !input.allowCi) throw new Error(`refused: the diff changes CI (${ci.map((f) => JSON.stringify(f)).join(", ")}): pass --allow-ci or --exclude them`);

    const title = titleFor(record);
    const result: PullRequest = {
      branch, base, files, leftOut, title, warnings,
      body: bodyFor(record, verified, leftOut),
      stat: await git(tree, ["diff", "--cached", "--stat", "--no-ext-diff", "--no-textconv", commit]),
    };
    if (dryRun) return result;

    await git(tree, ["commit", "--quiet", "-F", "-"], `${title}\n`);
    // Straight from the detached worktree: no local branch is made, so a failure leaves none behind.
    await git(tree, ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`]);
    try {
      const out = await run(input.bin?.gh ?? "gh", ["pr", "create", `--base=${base}`, `--head=${branch}`, `--title=${title}`, "--body-file", "-"], repo, result.body);
      return { ...result, url: out.trim() };
    } catch (error) {
      throw new Error(`pushed branch ${branch} to origin, but gh could not open the pull request: ${(error as Error).message}`);
    }
  } finally {
    await git(repo, ["worktree", "remove", "--force", tree]).catch(() => {});
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Checked before anything is left out: a path that leaves /app is never fine. */
function refusePathInside(path: string): void {
  if (path.startsWith("/") || path.split("/").includes("..")) throw new Error(`refused: unsafe path ${JSON.stringify(path)}`);
}

// ---- the command ----

export interface Source {
  show(id: string): Promise<CapsuleRecord>;
  verifiedDiff(machineId: string): Promise<VerifiedDiff>;
}

/** A fork that cannot be used, and why: the next one may do. */
class NotVerified extends Error {
  readonly status = 409;
}

export function remoteSource(api: string, token: string, actor: string): Source {
  const get = async <T>(path: string): Promise<T> => {
    const response = await fetch(api.replace(/\/+$/, "") + path, { headers: { authorization: `Bearer ${token}`, "x-capsule-actor": actor }, redirect: "error" });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (response.status === 409) throw new NotVerified(body.error);
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${body.error ?? ""}`.trim());
    return body as T;
  };
  return {
    show: (id) => get(`/api/capsules/${encodeURIComponent(id)}`),
    verifiedDiff: (machine) => get(`/api/forks/${encodeURIComponent(machine)}/verified-diff`),
  };
}

/** The given fork, or the only one whose current changes passed verify. */
export async function chooseFork(source: Source, record: CapsuleRecord, fork?: string): Promise<VerifiedDiff> {
  if (fork && !record.forks.some((f) => f.machineId === fork)) throw new Error(`${fork} is not a fork of ${record.id}`);
  const found: VerifiedDiff[] = [];
  const why: string[] = [];
  for (const machine of fork ? [fork] : record.forks.map((f) => f.machineId)) {
    try {
      found.push(await source.verifiedDiff(machine));
    } catch (error) {
      if ((error as { status?: number }).status !== 409) throw error;
      why.push(`\n  ${machine}: ${(error as Error).message}`);
    }
  }
  if (found.length > 1) throw new Error(`several forks passed verify, pass --fork: ${found.map((f) => f.machineId).join(", ")}`);
  if (!found[0]) throw new Error(why.length ? `no fork has a diff that passed verify:${why.join("")}` : `${record.id} has no forks: fork it, fix the bug and run verify`);
  return found[0];
}

/** `local` opens the service on this host; it is used when BUGFORK_API and BUGFORK_TOKEN are not both set. */
export async function prCommand(args: string[], local: () => Promise<Source & { stop(): Promise<void> }>, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      fork: { type: "string" },
      repo: { type: "string" },
      path: { type: "string" },
      base: { type: "string" },
      exclude: { type: "string", multiple: true },
      "allow-ci": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const [id] = positionals;
  if (!id) throw new Error("usage: bugfork pr <capsule> [--fork <machineId>] [--repo <path>] [--path <subdir>] [--base <branch>] [--exclude <pattern>]... [--allow-ci] [--dry-run]");
  const remote = env.BUGFORK_API && env.BUGFORK_TOKEN ? remoteSource(env.BUGFORK_API, env.BUGFORK_TOKEN, userInfo().username) : undefined;
  const opened = remote ? undefined : await local();
  try {
    const source = remote ?? opened!;
    const record = await source.show(id);
    const made = await openPullRequest({
      record,
      verified: await chooseFork(source, record, values.fork),
      repo: values.repo ?? process.cwd(),
      path: values.path,
      base: values.base,
      exclude: values.exclude,
      allowCi: values["allow-ci"],
      dryRun: values["dry-run"],
    });
    for (const warning of made.warnings) console.error(`warning: ${warning}`);
    for (const file of made.leftOut) console.log(`left out ${JSON.stringify(file.path)} (${file.why})`);
    if (made.url) console.log(`${made.url}\nbranch ${made.branch} into ${made.base}. Review it before you merge.`);
    else console.log(`dry run, nothing was pushed\nbranch ${made.branch}\nbase ${made.base}\nfiles\n${made.files.map((f) => `  ${JSON.stringify(f)}`).join("\n")}\n\n${made.stat}\ntitle ${made.title}\n\n${made.body}`);
    return 0;
  } finally {
    await opened?.stop();
  }
}
