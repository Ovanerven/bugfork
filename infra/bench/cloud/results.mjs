// Makes the tables of docs/CLOUD-RUNS.md from the saved runs:  node infra/bench/cloud/results.mjs <model>
// Also writes results-boxd-<model>.json. Nothing in it is typed by hand.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const here = fileURLToPath(new URL("../", import.meta.url)), model = process.argv[2] ?? "claude-sonnet-5-6", folder = `${here}runs-boxd/${model}/`;
const order = ["etherpad-copy", "etherpad-compact", "strapi-members", "payload-relation", "medusa-prices", "payload-contains", "mikro-version", "cron-last-run", "typeorm-upsert", "typeorm-times"];
const all = readdirSync(folder).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(folder + f, "utf8")));
const pick = ({ bug, arm, repeat, at, void: isVoid, voidReason, solved, judge, complete, extraPassed, extraChecks, seconds, secondsToFirstPass, secondsToComplete, turns, usd, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, limit, bugfork, bugforkDelayMs, startMs, conditions }) =>
  ({ bug, arm, repeat, at, void: isVoid, ...(voidReason && { voidReason }), solved: solved ?? false, judge, ...(extraChecks && { complete, extraPassed, extraChecks, secondsToComplete }), seconds, secondsToFirstPass, turns, usd, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens, ...(limit && { limit }), ...(bugfork && { bugfork, bugforkDelayMs }), startMs, snapshot: conditions.snapshot });
const runs = all.map(pick).sort((a, b) => a.repeat - b.repeat || order.indexOf(a.bug) - order.indexOf(b.bug) || b.arm.localeCompare(a.arm));
writeFileSync(`${here}results-boxd-${model}.json`, JSON.stringify({ place: "boxd", model, effort: [...new Set(all.map((r) => r.conditions.effort))].join(), runs }, null, 2) + "\n");

const k = (n) => `${Math.round(n / 1000).toLocaleString("en-US")}k`;
const good = (r) => `${r.solved ? "yes" : "**no**"}${r.extraChecks ? `, ${r.extraPassed} of ${r.extraChecks}` : ""}${r.limit ? ` (${r.limit} limit)` : ""}`;
const sides = ["without", "with"], complete = (r) => r.solved && r.complete !== false;
const row = (name, cells) => console.log(`| ${name} | ${cells.flat().join(" | ")} |`);
for (const round of new Set(runs.map((r) => r.repeat))) {
  const pairs = order.map((bug) => sides.map((arm) => runs.find((r) => !r.void && r.repeat === round && r.bug === bug && r.arm === arm))).filter(([a, b]) => a?.judge && b?.judge);
  console.log(`\n### Round ${round}\n`);
  row("Bug", [["Solved, extra checks: without", "with"], ["First working fix: without", "with"], ["Total time: without", "with"], ["Tokens: without", "with"], ["Price: without", "with"]]);
  row("---", Array(10).fill("---"));
  for (const p of pairs) row(p[0].bug, [p.map(good), p.map((r) => (r.secondsToFirstPass === null ? "never" : `${r.secondsToFirstPass} s`)), p.map((r) => `${r.seconds} s`), p.map((r) => (r.limit ? "not known" : k(r.totalTokens))), p.map((r) => (r.limit ? "not known" : `$${r.usd.toFixed(2)}`))]);
  // Claude Code gives the final count at the end, so a side that the clock stopped has none. Such a pair is in the times, not in these sums.
  const counted = pairs.filter((p) => p.every((r) => !r.limit)), note = counted.length < pairs.length ? ` (${counted.length} bugs)` : "";
  const total = (i, key, of = pairs) => of.reduce((n, p) => n + p[i][key], 0), both = (f) => [f(0), f(1)], passed = pairs.every((p) => p.every((r) => r.secondsToFirstPass !== null));
  row(`**All ${pairs.length}**`, [both((i) => `${pairs.filter((p) => p[i].solved).length} solved, ${pairs.filter((p) => complete(p[i])).length} complete`), both((i) => (passed ? `${total(i, "secondsToFirstPass")} s` : "")), both((i) => `${total(i, "seconds")} s`), both((i) => k(total(i, "totalTokens", counted)) + note), both((i) => `$${total(i, "usd", counted).toFixed(2)}${note}`)]);
  console.log("");
  row(`Tokens of round ${round}${note}`, ["Input", "Cache read", "Cache write", "Output"]);
  row("---", Array(4).fill("---"));
  for (const [i, arm] of sides.entries()) row(arm, ["inputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"].map((key) => total(i, key, counted).toLocaleString("en-US")));
}
const gone = runs.filter((r) => r.void);
if (gone.length) console.log(`\nVoid runs, done again: ${gone.map((r) => `${r.bug} ${r.arm}, round ${r.repeat}: ${r.voidReason}`).join("; ")}.`);
