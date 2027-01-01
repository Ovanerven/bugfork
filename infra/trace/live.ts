// Diagnoses saved failures on the host, with its own data folder: npx tsx infra/trace/live.ts <bug>...
// The results of 1 January 2027 are in infra/trace/results. Writes ~/trace-results/<bug>.json and removes the capsule again.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { loadConfig } from "../../packages/service/src/config.ts";
import { BugforkService } from "../../packages/service/src/service.ts";
import { virtaxVm } from "../../packages/service/src/vm.ts";
mkdirSync(homedir() + "/trace-results", { recursive: true });
for (const name of process.argv.slice(2)) {
  const from = JSON.parse(readFileSync(`${homedir()}/bench-bundles/${name}.json`, "utf8"));
  const config = loadConfig({ ...process.env, BUGFORK_DATA_DIR: homedir() + "/trace-data" });
  delete (config as any).webhook;
  const noDeveloper = process.env.NO_DEVELOPER === "1"; // The host cannot hold an 8 GB machine beside the others.
  const { prod, dev } = JSON.parse(readFileSync(new URL(`../../apps/bugs/${name}/bug.json`, import.meta.url), "utf8"));
  Object.assign(config, { appImage: from.prod, devImage: from.dev,
    replayImages: new Map([[prod.recorded, from.prod], [dev.recorded, from.dev]].filter(([r]) => r) as [string, string][]),
    ...(dev.memoryMiB ? { devMemoryMiB: +(process.env.GROW_MIB ?? dev.memoryMiB), maxMemoryMiB: Math.max(4096, dev.memoryMiB) } : {}) });
  if (noDeveloper) delete (config as any).devImage;
  // No spare disk per image: this goes through many images, and the pool is small.
  const service = new BugforkService(config, async () => Object.assign(await virtaxVm(), { keepImage: async () => {} }));
  for (const left of service.list()) await service.discard(left.id);
  const id = service.ingest(from.bundle, from.bundle.signature, { alone: true }).record.id;
  try {
    await service.reproduce(id); await service.drain();
    const r = service.show(id), d = r.diagnosis;
    writeFileSync(`${homedir()}/trace-results/${name}.json`, JSON.stringify({ name, needs: r.needs, matched: r.matched, diagnosis: d, timeline: r.timeline }, null, 1));
    console.log(`\n## ${name}  ${r.status}  ${r.needs?.verdict ?? "-"}  diagnose ${r.timeline.find((s) => s.step === "diagnose")?.ms} ms: ${r.timeline.find((s) => s.step === "diagnose")?.detail}`);
    if (d) { console.log(`   ${d.error.message.slice(0, 160)}\n   node ${d.node.failing} vs ${d.node.working}, vs ${d.comparedWith}, paused ${d.paused?.line} in ${d.paused?.ms} ms, saved in ${d.paused?.saveMs} ms, untouched ${d.untouched?.status} same=${d.untouched?.sameError}`);
      for (const f of d.frames) console.log(`   ${f.reached ? "=" : "x"} ${f.function} ${f.file}:${f.line}  ${f.code?.slice(0, 110)}\n` + f.differences.map((v) => `        ${v.variable}: ${v.failing.slice(0, 80)} | ${v.working.slice(0, 80)}`).join("\n"));
      for (const t of d.tries) console.log(`   TRY ${t.fixed ? (t.sameAnswer === false ? "other" : "FIXED") : "no   "} ${t.line} ${t.variable} = ${t.working.slice(0, 70)}  HTTP ${t.status}  fork ${t.forkMs} ms, ${t.ms} ms`); }
  } catch (e) { console.log(`## ${name} ERROR`, e); } finally { await service.discard(id); await service.close(); }
}
process.exit(0);
