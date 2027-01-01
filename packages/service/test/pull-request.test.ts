import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CapsuleRecord } from "@bugfork/contract";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { chooseFork, openPullRequest, prCommand, remoteSource, titleFor, type PullRequestInput, type Source, type VerifiedDiff } from "../src/pull-request.ts";
import { fixture } from "./harness.ts";

let root: string;
/** Its own temporary directory: the tests list it, and another checkout may run them at the same time. */
const temporary = mkdtempSync(join(tmpdir(), "bugfork-pr-test-"));
beforeAll(() => {
  vi.stubEnv("TMPDIR", temporary);
  // The developer's own git settings stay out of these tests.
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(temporary, { recursive: true, force: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (dir: string, files: Record<string, string | Buffer>) => {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
};
const identity = (dir: string) => {
  git(dir, "config", "user.name", "Dev Person");
  git(dir, "config", "user.email", "dev@example.com");
};

const APP = { "src/billing.ts": "export const total = () => -1;\n", "src/old.ts": "old\n" };
/** What only the replay image has. */
const IMAGE_ONLY = { "node_modules/dep/index.js": "dep\n" };

/** A bare origin and the developer's clone of it, with the app at `under`. */
function world(under = "", extra: Record<string, string> = {}) {
  root = mkdtempSync(join(tmpdir(), "bugfork pr test "));
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const repo = join(root, "dev repo");
  git(root, "clone", "-q", origin, repo);
  identity(repo);
  git(repo, "checkout", "-q", "-b", "main");
  put(repo, { "README.md": "readme\n" });
  put(join(repo, under), { ...APP, ...extra });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "app");
  git(repo, "push", "-q", "origin", "main");

  const image = join(root, "image");
  cpSync(join(repo, under), image, { recursive: true, filter: (from) => !from.endsWith("/.git") });
  put(image, IMAGE_ONLY);
  git(image, "init", "-q");
  identity(image);
  git(image, "add", "-A");
  git(image, "commit", "-q", "-m", "image");

  const log = join(root, "gh.json");
  const gh = join(root, "gh");
  writeFileSync(gh, `#!${process.execPath}
const fs = require("fs");
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), body: fs.readFileSync(0, "utf8"), cwd: process.cwd() }));
if (fs.existsSync(${JSON.stringify(join(root, "gh-fails"))})) { console.error("no auth"); process.exit(1); }
console.log("https://github.com/o/r/pull/7");
`);
  chmodSync(gh, 0o755);

  const bundle = fixture();
  bundle.app.commit = git(repo, "rev-parse", "--short", "HEAD").trim();
  const record: CapsuleRecord = {
    id: bundle.id, status: "captured", bundle, timeline: [], expiresAt: "2027-01-07T00:00:00.000Z",
    forks: [{ machineId: "mch_1", createdAt: "x", by: "claude", purpose: "agent" }],
  };

  /** The diff the service would take after these edits in a fork. */
  const diff = (edit: (dir: string) => void) => {
    edit(image);
    git(image, "add", "--intent-to-add", ".");
    const patch = git(image, "diff", "HEAD", "--binary", "--no-renames");
    git(image, "reset", "-q", "--hard");
    git(image, "clean", "-qfd");
    return patch;
  };
  const input = (patch: string, more: Partial<PullRequestInput> = {}): PullRequestInput => ({
    record, verified: { machineId: "mch_1", patch, verifiedAt: "2026-12-31T10:00:00.000Z", status: 200 }, repo, bin: { gh }, ...more,
  });
  const branches = () => git(origin, "for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n");
  const show = (path: string) => git(origin, "show", `bugfork/${record.id}:${path}`);
  const ghCall = () => (existsSync(log) ? (JSON.parse(readFileSync(log, "utf8")) as { args: string[]; body: string }) : undefined);
  /** Everything of the developer's clone that must not change. */
  const state = () => [git(repo, "status", "--porcelain"), git(repo, "diff", "HEAD"), git(repo, "for-each-ref", "refs/heads"), git(repo, "worktree", "list"), git(repo, "symbolic-ref", "HEAD")].join("\n");
  return { repo, origin, record, diff, input, branches, show, ghCall, state, gh, log };
}

const fix = (dir: string) => put(dir, { "src/billing.ts": "export const total = () => 0;\n" });
const scratch = () => readdirSync(tmpdir()).filter((n) => n.startsWith("bugfork-pr-"));

describe("openPullRequest", () => {
  it("pushes exactly the verified change to its own branch and opens a pull request", async () => {
    const w = world();
    const binary = Buffer.from([0, 1, 2, 255, 0, 10, 13]);
    const patch = w.diff((dir) => {
      fix(dir);
      put(dir, { "docs/a file 'with' \"quotes\".txt": "new\n", "img.bin": binary });
      rmSync(join(dir, "src/old.ts"));
    });
    // Uncommitted work of the developer, staged and not.
    put(w.repo, { "README.md": "half done\n", "notes.txt": "mine\n" });
    git(w.repo, "add", "notes.txt");
    const before = w.state();
    w.record.matched = { image: "10.1.2.3:5000/team/postgres:17-trixie", services: ["postgres"], cpus: 2, memoryMiB: 2048, notes: ["memory raised for the VM", "The recorded app image registry.corp.example/shop/app:1 and localhost:5000/b@sha256:ab did not choose, 1.5 CPUs."] };
    w.record.needs = { verdict: "environment", controls: [{ name: "dev-environment", reproduced: false, status: 200, ms: 1 }] };
    const made = await openPullRequest(w.input(patch));

    const branch = `bugfork/${w.record.id}`;
    expect(made.url).toBe("https://github.com/o/r/pull/7");
    expect(w.branches().sort()).toEqual([branch, "main"]);
    expect(git(w.origin, "diff", "--name-status", "--no-renames", "main", branch).trim().split("\n").sort()).toEqual([
      'A\t"docs/a file \'with\' \\"quotes\\".txt"', "A\timg.bin", "D\tsrc/old.ts", "M\tsrc/billing.ts",
    ].sort());
    expect(w.show("src/billing.ts")).toBe("export const total = () => 0;\n");
    expect(execFileSync("git", ["show", `${branch}:img.bin`], { cwd: w.origin })).toEqual(binary);
    expect(git(w.origin, "log", "--format=%an <%ae>|%s", "main..".concat(branch)).trim()).toBe("Dev Person <dev@example.com>|Fix InvoiceTotalNegativeError in GET /api/invoice/preview");
    expect(w.ghCall()!.args).toEqual(["pr", "create", "--base=main", `--head=${branch}`, "--title=Fix InvoiceTotalNegativeError in GET /api/invoice/preview", "--body-file", "-"]);
    const { body } = w.ghCall()!;
    for (const part of ["a VM rebuilt from a redacted bundle", w.record.bundle.error.fingerprint, "`team/postgres:17-trixie` with 2 CPUs and 2048 MiB", "`memory raised for the VM`", "did not appear in the developer's", "2 earlier requests and the failing request", "HTTP 200 without the original error", "2026-12-31T10:00:00.000Z", "Review it before you merge. Bugfork does not merge."]) {
      expect(body).toContain(part);
    }
    expect(body).toContain("The recorded app image shop/app:1 and b@sha256:ab did not choose, 1.5 CPUs.");
    expect(body).not.toMatch(/10\.1\.2\.3|corp|localhost/);
    expect(body).not.toContain("Left out");
    expect(w.state()).toBe(before);
    expect(scratch()).toEqual([]);
  });

  it("warns the reviewer when the fix does not help everyone", async () => {
    const w = world();
    const input = w.input(w.diff(fix));
    await openPullRequest({ ...input, verified: { ...input.verified, answer: "same", stillFail: ["America/Louisville"] } });
    expect(w.ghCall()!.body).toContain("still fails with 1 other value that failed in production: `America/Louisville`");
  });

  it("tells the reviewer whether the answer was the right one", async () => {
    for (const [answer, said] of [["same", "the one that a working copy gives"], ["different", "accepted that with `--accept-answer`"], ["not-compared", "check that it is right"]] as const) {
      const w = world();
      const input = w.input(w.diff(fix));
      await openPullRequest({ ...input, verified: { ...input.verified, answer } });
      expect(w.ghCall()!.body).toContain(said);
    }
  });

  it("runs no hook, not even one the patch edits", async () => {
    const w = world("", { ".husky/pre-commit": "#!/bin/sh\nexit 0\n" });
    chmodSync(join(w.repo, ".husky/pre-commit"), 0o755);
    git(w.repo, "update-index", "--chmod=+x", ".husky/pre-commit");
    git(w.repo, "commit", "-qam", "hook");
    git(w.repo, "push", "-q", "origin", "main");
    git(w.repo, "config", "core.hooksPath", ".husky");
    w.record.bundle.app.commit = git(w.repo, "rev-parse", "HEAD").trim();
    const marker = join(root, "ran");
    const hook = `#!/bin/sh\ntouch '${marker}'\n`;
    const patch = w.diff((dir) => {
      put(dir, { ".husky/pre-commit": hook });
      chmodSync(join(dir, ".husky/pre-commit"), 0o755);
      for (const name of ["post-checkout", "commit-msg", "pre-push"]) {
        put(dir, { [`.husky/${name}`]: hook });
        chmodSync(join(dir, `.husky/${name}`), 0o755);
      }
    });
    await openPullRequest(w.input(patch));
    expect(w.show(".husky/pre-commit")).toBe(hook);
    expect(existsSync(marker)).toBe(false);
  });

  it("leaves out what only the replay image has and what is excluded", async () => {
    const w = world();
    const patch = w.diff((dir) => {
      fix(dir);
      put(dir, { "node_modules/dep/index.js": "changed\n", "debug/trace.log": "log\n", "scratch.tmp": "x\n" });
    });
    const made = await openPullRequest(w.input(patch, { exclude: ["debug", "*.tmp"] }));
    expect(made.files).toEqual(["src/billing.ts"]);
    expect(made.leftOut).toEqual([
      { path: "debug/trace.log", why: "excluded" },
      { path: "node_modules/dep/index.js", why: "not in the recorded commit" },
      { path: "scratch.tmp", why: "excluded" },
    ]);
    expect(git(w.origin, "diff", "--name-only", "main", `bugfork/${w.record.id}`).trim()).toBe("src/billing.ts");
    expect(w.ghCall()!.body).toContain("This branch without them was not run.");
    expect(w.ghCall()!.body).toContain("- `node_modules/dep/index.js` (not in the recorded commit)");
  });

  it("refuses when nothing is left", async () => {
    const w = world();
    await expect(openPullRequest(w.input(w.diff(fix), { exclude: ["src/**"] }))).rejects.toThrow("nothing left to commit");
    expect(w.branches()).toEqual(["main"]);
    expect(scratch()).toEqual([]);
  });

  it("puts the change under --path in a monorepo", async () => {
    const w = world("apps/the ledger");
    await openPullRequest(w.input(w.diff((dir) => (fix(dir), put(dir, { "src/new.ts": "new\n" }))), { path: "./apps/the ledger/" }));
    expect(w.show("apps/the ledger/src/billing.ts")).toBe("export const total = () => 0;\n");
    expect(w.show("apps/the ledger/src/new.ts")).toBe("new\n");
  });

  it.each([
    ["a symlink", (dir: string) => symlinkSync("/etc/passwd", join(dir, "link")), "symlink"],
    ["a file turned symlink", (dir: string) => (rmSync(join(dir, "src/old.ts")), symlinkSync("/etc/passwd", join(dir, "src/old.ts"))), "symlink"],
    [".gitattributes", (dir: string) => put(dir, { "src/.GitAttributes": "* filter=x\n" }), "GitAttributes"],
    [".gitmodules", (dir: string) => put(dir, { ".gitmodules": "[submodule]\n" }), "gitmodules"],
    ["a workflow", (dir: string) => put(dir, { ".github/Workflows/x.yml": "on: push\n" }), "changes CI"],
    ["a Jenkinsfile", (dir: string) => put(dir, { "ci/Jenkinsfile": "x\n" }), "changes CI"],
    ["bytes that are not text", (dir: string) => put(dir, { "src/latin.ts": "caf\ufffd\n" }), "not UTF-8"],
  ])("refuses %s", async (_name, edit, why) => {
    const w = world();
    const patch = w.diff((dir) => (fix(dir), edit(dir)));
    await expect(openPullRequest(w.input(patch))).rejects.toThrow(why);
    expect(w.branches()).toEqual(["main"]);
    expect(w.ghCall()).toBeUndefined();
    expect(scratch()).toEqual([]);
    expect(git(w.repo, "worktree", "list").trim().split("\n")).toHaveLength(1);
  });

  it("refuses hand-made patches that leave the tree, hide a second change or add a submodule", async () => {
    const w = world();
    const added = (path: string, mode = "100644") => `diff --git a/${path} b/${path}\nnew file mode ${mode}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`;
    for (const patch of [
      added("../outside"),
      added(".git/config"),
      added("src/.GIT/x"),
      added("/etc/x"),
      added("sub", "160000").replace("+x\n", `+Subproject commit ${"a".repeat(40)}\n`),
      `${added("fine")}--- /dev/null\n+++ b/.github/workflows/hidden.yml\n@@ -0,0 +1 @@\n+x\n`,
      "--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+x\n",
      "diff --git a/src/old.ts b/src/new.ts\nsimilarity index 100%\nrename from src/old.ts\nrename to src/new.ts\n",
    ]) {
      await expect(openPullRequest(w.input(patch))).rejects.toThrow();
    }
    expect(w.branches()).toEqual(["main"]);
    expect(existsSync(join(tmpdir(), "outside"))).toBe(false);
    expect(scratch()).toEqual([]);
  });

  it("takes CI changes with --allow-ci", async () => {
    const w = world();
    await openPullRequest(w.input(w.diff((dir) => put(dir, { ".github/workflows/x.yml": "on: push\n" })), { allowCi: true }));
    expect(w.show(".github/workflows/x.yml")).toBe("on: push\n");
  });

  it("dry run leaves no trace and shows what would happen", async () => {
    const w = world();
    const before = w.state();
    const made = await openPullRequest(w.input(w.diff(fix), { dryRun: true }));
    expect(made).toMatchObject({ branch: `bugfork/${w.record.id}`, base: "main", files: ["src/billing.ts"], title: "Fix InvoiceTotalNegativeError in GET /api/invoice/preview" });
    expect(made.stat).toContain("1 file changed");
    expect(made.body).toContain("Review it before you merge.");
    expect(made.url).toBeUndefined();
    expect(w.state()).toBe(before);
    expect(w.branches()).toEqual(["main"]);
    expect(w.ghCall()).toBeUndefined();
    expect(scratch()).toEqual([]);
  });

  it("refuses a commit it cannot find or that is not a commit id", async () => {
    const w = world();
    const patch = w.diff(fix);
    for (const [commit, why] of [["0123456789", "is not in"], ["main", "no git commit"], ["--upload-pack=x", "no git commit"]] as const) {
      w.record.bundle.app.commit = commit;
      await expect(openPullRequest(w.input(patch))).rejects.toThrow(why);
    }
  });

  it("refuses a branch that exists, locally or on origin", async () => {
    const w = world();
    const patch = w.diff(fix);
    const branch = `bugfork/${w.record.id}`;
    git(w.repo, "branch", branch);
    await expect(openPullRequest(w.input(patch))).rejects.toThrow("exists already");
    git(w.repo, "branch", "-D", branch);
    git(w.repo, "push", "-q", "origin", `main:${branch}`);
    git(w.repo, "update-ref", "-d", `refs/remotes/origin/${branch}`);
    await expect(openPullRequest(w.input(patch))).rejects.toThrow("exists already on origin");
  });

  it("names the pushed branch when gh fails, and leaves no local branch", async () => {
    const w = world();
    writeFileSync(join(root, "gh-fails"), "");
    const before = git(w.repo, "branch");
    await expect(openPullRequest(w.input(w.diff(fix)))).rejects.toThrow(`pushed branch bugfork/${w.record.id} to origin, but gh could not open the pull request: no auth`);
    expect(w.branches()).toContain(`bugfork/${w.record.id}`);
    expect(git(w.repo, "branch")).toBe(before);
  });

  it("lets no value of the bundle mention, link, break out or close an issue", async () => {
    const w = world();
    w.record.bundle.error.name = "Boom` @admin\n<img src=x> fixes #1 GH-2 https://github.com/o/r/issues/3 $(touch x)";
    w.record.bundle.trigger.path = "/a b/'\"; rm -rf ~\n# heading";
    const made = await openPullRequest(w.input(w.diff(fix)));
    expect(made.title).not.toMatch(/[@#<>`\n$]|GH-|:\/\//);
    expect(made.title.length).toBeLessThanOrEqual(100);
    expect(w.ghCall()!.args[4]).toBe(`--title=${made.title}`);
    // Outside code spans nothing of the values is left.
    const prose = made.body.replace(/`[^`\n]*`/g, "");
    expect(prose).not.toMatch(/@admin|<img|# heading|fixes #|rm -rf/);
    expect(git(w.origin, "log", "-1", "--format=%B", `bugfork/${w.record.id}`).trim()).toBe(made.title);
    expect(titleFor(w.record)).toBe(made.title);
  });
});

describe("chooseFork", () => {
  const source = (verified: string[]): Source => ({
    show: async () => { throw new Error("unused"); },
    verifiedDiff: async (machineId) => {
      if (!verified.includes(machineId)) throw Object.assign(new Error("changed since verify passed"), { status: 409 });
      return { machineId, patch: "p", verifiedAt: "x", status: 200 };
    },
  });
  const record = { id: "cap_x", forks: [{ machineId: "mch_1" }, { machineId: "mch_2" }] } as CapsuleRecord;

  it("takes the only verified fork, asks when there are several and says why when there is none", async () => {
    expect((await chooseFork(source(["mch_2"]), record)).machineId).toBe("mch_2");
    expect((await chooseFork(source(["mch_1", "mch_2"]), record, "mch_1")).machineId).toBe("mch_1");
    await expect(chooseFork(source(["mch_1", "mch_2"]), record)).rejects.toThrow("pass --fork: mch_1, mch_2");
    await expect(chooseFork(source([]), record)).rejects.toThrow(/mch_1: changed since verify passed[\s\S]*mch_2:/);
    await expect(chooseFork(source([]), record, "mch_9")).rejects.toThrow("not a fork");
    await expect(chooseFork(source([]), { ...record, forks: [] })).rejects.toThrow("has no forks");
  });
});

describe("over HTTP", () => {
  it("reads the record and the verified diff with the token, without opening a local service", async () => {
    const w = world();
    const verified: VerifiedDiff = { machineId: "mch_1", patch: w.diff(fix), verifiedAt: "2026-12-31T10:00:00.000Z", status: 200 };
    const asked: string[] = [];
    const server = createServer((request, response) => {
      asked.push(`${request.url} ${request.headers.authorization}`);
      const diff = request.url!.endsWith("/verified-diff");
      response.writeHead(request.url!.includes("mch_gone") ? 404 : 200).end(JSON.stringify(diff ? verified : w.record));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const out: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: string) => void out.push(line));
    const local = vi.fn();
    try {
      expect(await prCommand([w.record.id, "--repo", w.repo, "--dry-run"], local, { BUGFORK_API: url, BUGFORK_TOKEN: "t" })).toBe(0);
      expect(local).not.toHaveBeenCalled();
      expect(asked).toEqual([`/api/capsules/${w.record.id} Bearer t`, "/api/forks/mch_1/verified-diff Bearer t"]);
      expect(out.join("\n")).toContain("dry run, nothing was pushed");
      expect(out.join("\n")).toContain("src/billing.ts");
      await expect(remoteSource(url, "t", "me").verifiedDiff("mch_gone")).rejects.toThrow("HTTP 404");
    } finally {
      log.mockRestore();
      server.closeAllConnections();
      server.close();
    }
  });
});
