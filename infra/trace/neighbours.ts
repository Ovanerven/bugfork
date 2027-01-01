// Finds the other affected values of saved failures on the host, then checks fixes: npx tsx infra/trace/neighbours.ts <bug>...
// Fixes are <bug>.narrow.patch in infra/trace/neighbours (ours, they play a fix that is too small) and the bug's own fix.
// Writes ~/lab-zones-results/<bug>.json and removes the capsule again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { loadConfig } from "../../packages/service/src/config.ts";
import { BugforkService } from "../../packages/service/src/service.ts";
import { virtaxVm } from "../../packages/service/src/vm.ts";
const results = homedir() + "/lab-zones-results";
mkdirSync(results, { recursive: true });
const here = (path: string) => new URL(path, import.meta.url);
for (const name of process.argv.slice(2)) {
  const from = JSON.parse(readFileSync(`${homedir()}/bench-bundles/${name}.json`, "utf8"));
  const config = loadConfig({ ...process.env, BUGFORK_DATA_DIR: homedir() + "/lab-zones-data" });
  delete (config as any).webhook;
  if (from.prod) {
    const { prod, dev } = JSON.parse(readFileSync(here(`../../apps/bugs/${name}/bug.json`), "utf8"));
    Object.assign(config, { appImage: from.prod, devImage: from.dev,
      replayImages: new Map([[prod.recorded, from.prod], [dev.recorded, from.dev]].filter(([r]) => r) as [string, string][]) });
  }
  // Umami's rebuild needs a Google font that its image keeps for a day. Only here: the fork goes back to that day.
  if (name === "umami") config.restartCmd = `date -s "2026-12-30 23:00:00" && ${config.restartCmd}`;
  const bundle = from.bundle ?? from;
  const service = new BugforkService(config, async () => Object.assign(await virtaxVm(), { keepImage: async () => {} }));
  for (const left of service.list()) await service.discard(left.id);
  const id = service.ingest(bundle, bundle.signature, { alone: true }).record.id;
  try {
    await service.reproduce(id); await service.drain();
    const r = service.show(id);
    const step = r.timeline.find((s) => s.step === "neighbours");
    console.log(`\n## ${name}  ${r.status}  ${r.needs?.verdict ?? "-"}  neighbours ${step?.ms ?? "-"} ms: ${step?.detail ?? "no value of a known kind in the request"}`);
    for (const n of r.neighbours ?? []) console.log("  ", n.affected.slice(0, 60).join(" "));
    const fixes: Record<string, unknown> = {};
    const patches = name === "umami" ? { upstream: "../../apps/umami-capsule/patches/upstream-fix.patch" }
      : { real: `../../apps/bugs/${name}/${name === "aurral" ? "upstream" : "fix"}.patch` };
    for (const [fix, path] of Object.entries({ narrow: `neighbours/${name}.narrow.patch`, ...patches })) {
      if (!r.neighbours || !existsSync(here(path))) continue;
      const { machineId } = await service.fork(id, "agent", "lab-zones");
      try {
        await service.apply(machineId, readFileSync(here(path), "utf8"));
        const v = await service.verify(machineId);
        fixes[fix] = v;
        console.log(`   ${fix} fix: ${v.passed ? "PASSED" : "failed"} HTTP ${v.status} in ${v.ms} ms, ${v.steps.filter((s) => s.step === "neighbours").map((s) => `${s.detail} (${s.ms} ms)`)}`);
        for (const n of v.neighbours ?? []) console.log("     ", n.stillFail.slice(0, 60).join(" "));
      } catch (e) { fixes[fix] = String(e); console.log(`   ${fix} fix ERROR`, e); } finally { await service.remove(machineId); }
    }
    writeFileSync(`${results}/${name}.json`, JSON.stringify({ name, needs: r.needs, matched: r.matched, neighbours: r.neighbours, fixes, timeline: service.show(id).timeline }, null, 1));
  } catch (e) { console.log(`## ${name} ERROR`, e); } finally { await service.discard(id); await service.close(); }
}
process.exit(0);
