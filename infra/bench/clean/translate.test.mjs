// node infra/bench/clean/translate.test.mjs: each known fix goes to the cleaned app and comes back as the same change.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { hooks } from "./hooks.mjs";
import { translate } from "./translate.mjs";
const repo = fileURLToPath(new URL("../../../", import.meta.url)), dir = process.env.BENCH_DIR ?? homedir() + "/bugfork-bench";
const lines = (p) => p.split("\n").filter((l) => /^[+-]/.test(l)).join("\n");
for (const bug of Object.keys(hooks)) {
  if (!existsSync(`${dir}/bugs/${bug}/clean`)) { console.log("skip", bug, "no cleaned copy yet"); continue; }
  const file = [`infra/killtest/claude-code-fix.patch`, `apps/bugs/${bug}/fix.patch`, `apps/bugs/${bug}/upstream.patch`].slice(bug === "umami" ? 0 : 1).find((f) => existsSync(repo + f));
  try {
    const fix = readFileSync(repo + file, "utf8"), cleaned = translate(bug, fix, 2), back = translate(bug, cleaned, 1);
    const ok = lines(back) === lines(fix) && !/bugfork|capsule/i.test(lines(cleaned));
    console.log(ok ? "ok  " : "FAIL", bug, `${cleaned.length} bytes`);
    if (!ok) process.exitCode = 1;
  } catch (error) { console.log("FAIL", bug, error.message.slice(0, 300)); process.exitCode = 1; }
}
