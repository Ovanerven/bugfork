// node infra/bench/clean/hooks.test.mjs: the list in hooks.mjs gives production's files back, for every bug, and nothing of Bugfork stays.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { change, hooks } from "./hooks.mjs";
let bad = 0;
for (const [bug, { pairs, removed = [] }] of Object.entries(hooks)) {
  const git = (...args) => execFileSync("git", ["-C", `${process.env.BENCH_DIR ?? homedir() + "/bugfork-bench"}/bugs/${bug}/app`, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  const problems = [];
  for (const file of new Set(pairs.map((p) => p[0]))) {
    try {
      const production = git("show", "HEAD:" + file), cleaned = change(bug, file, production, 2);
      if (/bugfork|capsule/i.test(cleaned)) problems.push(file + " still names Bugfork");
      if (change(bug, file, cleaned, 1) !== production) problems.push(file + " does not come back");
    } catch (error) { problems.push(error.message); }
  }
  const named = execFileSync("sh", ["-c", `git -C "$1" grep -liE 'bugfork|/opt/capsule|x-capsule|@capsule' HEAD || true`, "sh", git("rev-parse", "--show-toplevel").trim()], { encoding: "utf8" }).split("\n").filter(Boolean).map((l) => l.slice(5));
  for (const file of named) if (!pairs.some((p) => p[0] === file) && !removed.some((r) => file === r || file.startsWith(r + "/"))) problems.push("not in the list: " + file);
  console.log(problems.length ? "FAIL" : "ok  ", bug, problems.join("; "));
  bad += problems.length;
}
process.exitCode = bad ? 1 : 0;
