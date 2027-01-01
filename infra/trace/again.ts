// Diagnoses saved failures on the host, and checks patches with verify: npx tsx infra/trace/again.ts <bug>[=<label>:<patch file>,...] ...
// Writes ~/lab-again-results/<bug>.json and removes the capsule again. The results are in infra/trace/again.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { loadConfig } from "../../packages/service/src/config.ts";
import { againText } from "../../packages/service/src/render.ts";
import { BugforkService } from "../../packages/service/src/service.ts";
import { virtaxVm } from "../../packages/service/src/vm.ts";
const out = homedir() + "/lab-again-results";
mkdirSync(out, { recursive: true });
for (const arg of process.argv.slice(2)) {
  const [name, patches] = arg.split("=") as [string, string?];
  const from = JSON.parse(readFileSync(`${homedir()}/bench-bundles/${name}.json`, "utf8"));
  const config = loadConfig({ ...process.env, BUGFORK_DATA_DIR: homedir() + "/lab-again-data" });
  delete (config as any).webhook;
  const { prod, dev } = JSON.parse(readFileSync(new URL(`../../apps/bugs/${name}/bug.json`, import.meta.url), "utf8"));
  Object.assign(config, { appImage: from.prod, devImage: from.dev,
    replayImages: new Map([[prod.recorded, from.prod], [dev.recorded, from.dev]].filter(([r]) => r) as [string, string][]),
    ...(dev.memoryMiB ? { devMemoryMiB: +(process.env.GROW_MIB ?? dev.memoryMiB), maxMemoryMiB: Math.max(4096, dev.memoryMiB) } : {}) });
  // The host cannot hold an 8 GB machine beside the others.
  if (process.env.NO_DEVELOPER === "1") delete (config as any).devImage;
  // No spare disk per image: this goes through many images, and the pool is small.
  const service = new BugforkService(config, async () => Object.assign(await virtaxVm(), { keepImage: async () => {} }));
  for (const left of service.list()) await service.discard(left.id);
  const id = service.ingest(from.bundle, from.bundle.signature, { alone: true }).record.id;
  try {
    await service.reproduce(id);
    await service.drain();
    const checks = [];
    for (const patch of patches?.split(",") ?? []) {
      const [label, file] = patch.split(":") as [string, string?];
      const { machineId } = await service.fork(id, "agent", "lab-again");
      if (file) await service.apply(machineId, readFileSync(file, "utf8"));
      const result = await service.verify(machineId);
      checks.push({ label, file, result });
      console.log(`   VERIFY ${label}: passed=${result.passed} HTTP ${result.status} ${result.again ? againText(result.again) : ""} ${result.again?.statuses} ${result.ms} ms, of which again ${result.again?.ms} ms`);
    }
    const r = service.show(id), d = r.diagnosis, step = r.timeline.find((s) => s.step === "diagnose");
    writeFileSync(`${out}/${name}.json`, JSON.stringify({ name, needs: r.needs, matched: r.matched, diagnosis: d, ...(checks.length ? { checks } : {}), timeline: r.timeline }, null, 1));
    console.log(`## ${name}  ${r.status}  ${r.needs?.verdict ?? "-"}  diagnose ${step?.ms} ms: ${step?.detail}`);
    if (d) console.log(`   ${d.error.message.slice(0, 160)}  untouched ${d.untouched?.status} same=${d.untouched?.sameError} ${d.incomplete ?? ""}`);
    for (const t of d?.tries ?? []) console.log(`   TRY ${t.fixed ? (t.sameAnswer === false ? "other" : "FIXED") : "no   "} ${t.line} ${t.variable}: ${t.failing.slice(0, 60)} | ${t.working.slice(0, 60)}  HTTP ${t.status}  ${t.ms} ms  ${t.again ? `${againText(t.again)} [${t.again.statuses}] ${t.again.ms} ms` : ""}`);
  } catch (e) { console.log(`## ${name} ERROR`, e); } finally { await service.discard(id); await service.close(); }
}
process.exit(0);
