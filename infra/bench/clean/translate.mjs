// A patch for the cleaned app, as a patch for production's repository, and the other way around.
// Works on git's own data, without a working folder. Needs bugs/<bug>/app and bugs/<bug>/clean from `bench.mjs prepare`.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { change, hooks } from "./hooks.mjs";

const dir = process.env.BENCH_DIR ?? homedir() + "/bugfork-bench";

/** to: 1 for production, 2 for the cleaned app. Throws when the patch does not apply, or when it changed a line with a hook. */
export function translate(bug, patch, to) {
  if (!patch.trim()) return patch;
  const git = (side, args, input) => execFileSync("git", ["-C", `${dir}/bugs/${bug}/${side === 2 ? "clean" : "app"}`, ...args],
    { input, env: { ...process.env, GIT_INDEX_FILE: `${dir}/translate-${process.pid}-${side}` }, maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"] });
  const from = 3 - to;
  for (const side of [1, 2]) git(side, ["read-tree", "HEAD"]);
  git(from, ["apply", "--cached", "--whitespace=nowarn", "-"], patch);
  const raw = git(from, ["diff", "--cached", "--raw", "--no-renames", "--no-abbrev", "-z", "HEAD"]).toString().split("\0");
  const entries = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [, mode, , id] = raw[i].split(" "), path = raw[i + 1];
    if (/^0+$/.test(id)) { entries.push(`0 ${id}\t${path}`); continue; }
    let content = git(from, ["cat-file", "blob", id]);
    if (hooks[bug].pairs.some((p) => p[0] === path)) content = change(bug, path, content.toString(), to);
    entries.push(`${mode} ${git(to, ["hash-object", "-w", "--stdin"], content).toString().trim()}\t${path}`);
  }
  git(to, ["update-index", "-z", "--index-info"], entries.join("\0") + "\0");
  return git(to, ["diff", "--cached", "--binary", "--no-renames", "--no-ext-diff", "HEAD"]).toString();
}
