import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Untracked files that never belong in a fix: they would leave this computer and end up in the pull request. */
const never = [".env*", ".mcp.json", ".npmrc", ".netrc", "*.pem", "*.key", "id_rsa*", "id_ed25519*", ".claude/**", "node_modules/**"]
  .map((name) => `:(exclude,glob)**/${name}`);

/**
 * The uncommitted changes of a project on this computer as one patch, new files included, with paths from
 * that folder. It works on a copy of the index, so what the person has staged stays as it is.
 */
export async function changesIn(checkout: string): Promise<{ patch: string; files: string[] }> {
  if (!isAbsolute(checkout)) throw new Error("checkout must be an absolute path");
  if (!await stat(checkout).then((s) => s.isDirectory(), () => false)) throw new Error("No such folder: " + checkout);
  const temporary = await mkdtemp(join(tmpdir(), "bugfork-index-"));
  const git = async (...args: string[]) => {
    const { stdout } = await run("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", checkout, ...args], {
      env: { ...process.env, GIT_INDEX_FILE: join(temporary, "index"), GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  };
  try {
    const index = await git("rev-parse", "--path-format=absolute", "--git-dir")
      .catch(() => { throw new Error("Not a git repository: " + checkout); });
    await copyFile(join(index.trim(), "index"), join(temporary, "index")).catch(() => git("read-tree", "HEAD"));
    await git("add", "-u", "--", ".");
    await git("add", "-A", "--", ".", ...never);
    const diff = ["diff", "--cached", "--relative", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv"];
    const files = (await git(...diff, "--name-only", "-z", "HEAD")).split("\0").filter(Boolean);
    if (!files.length) throw new Error("No uncommitted changes in " + checkout);
    return { patch: await git(...diff, "--binary", "--src-prefix=a/", "--dst-prefix=b/", "HEAD"), files };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
