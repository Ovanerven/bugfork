// Changes one part of saved failures at a time, on the host: npx tsx infra/trace/space.ts <bug>...
// Writes ~/lab-space-results/<bug>.json and removes the capsule again. TRY: {"<bug>": {"Node 20": "<image>"}} as a file.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { loadConfig } from "../../packages/service/src/config.ts";
import { renderSpace, renderVariations } from "../../packages/service/src/render.ts";
import { BugforkService } from "../../packages/service/src/service.ts";
import { virtaxVm } from "../../packages/service/src/vm.ts";
const out = homedir() + "/lab-space-results";
mkdirSync(out, { recursive: true });
const tries = process.env.TRY ? JSON.parse(readFileSync(process.env.TRY, "utf8")) : {};
const root = new URL("../../", import.meta.url).pathname;
for (const name of process.argv.slice(2)) {
  const saved = JSON.parse(readFileSync(`${homedir()}/bench-bundles/${name}.json`, "utf8"));
  const config = loadConfig({ ...process.env, BUGFORK_DATA_DIR: homedir() + "/lab-space-data", BUGFORK_TRY_IMAGES: JSON.stringify(tries[name] ?? {}) });
  delete (config as any).webhook;
  if (saved.prod) {
    const { prod, dev } = JSON.parse(readFileSync(`${root}apps/bugs/${name}/bug.json`, "utf8"));
    Object.assign(config, { appImage: saved.prod, devImage: saved.dev,
      replayImages: new Map([[prod.recorded, saved.prod], [dev.recorded, saved.dev]].filter(([r]) => r) as [string, string][]),
      ...(dev.memoryMiB ? { devMemoryMiB: dev.memoryMiB, maxMemoryMiB: Math.max(4096, dev.memoryMiB) } : {}) });
    // The host cannot hold an 8 GB machine beside the others.
    if (dev.memoryMiB) delete (config as any).devImage;
  }
  const bundle = saved.bundle ?? saved;
  const service = new BugforkService(config, async () => Object.assign(await virtaxVm(), { keepImage: async () => {} }));
  for (const left of service.list()) await service.discard(left.id);
  const id = service.ingest(bundle, bundle.signature, { alone: true }).record.id;
  try {
    await service.reproduce(id);
    await service.drain();
    const r = service.show(id), steps = r.timeline.filter((s) => ["diagnose", "neighbours", "space"].includes(s.step));
    console.log(`\n## ${name}  ${r.status}  ${r.needs?.verdict ?? "-"}  ${steps.map((s) => `${s.step} ${s.ms} ms`).join(", ")}\n${renderSpace(r).join("\n")}`);
    if (r.diagnosis?.sizes) console.log("   sizes", r.diagnosis.sizes.map((s) => `${s.memoryMiB}:${s.status}:${s.ms}ms`).join(" "));
    const patch = ["fix.patch", "upstream.patch"].map((f) => `${root}apps/bugs/${name}/${f}`).find((f) => existsSync(f));
    let fixed;
    if (patch && process.env.FIX) {
      const { machineId } = await service.fork(id, "agent", "lab-space");
      try {
        await service.apply(machineId, readFileSync(patch, "utf8"));
        fixed = await service.elsewhere(machineId);
        console.log(`   with the fix\n${renderVariations(fixed).join("\n")}`);
      } catch (e) { console.log("   fix ERROR", String(e).slice(0, 300)); } finally { await service.remove(machineId); }
    }
    writeFileSync(`${out}/${name}.json`, JSON.stringify({ name, needs: r.needs, matched: r.matched, space: r.space, sizes: r.diagnosis?.sizes, cause: r.diagnosis?.cause, fixed, timeline: steps }, null, 1));
  } catch (e) { console.log(`## ${name} ERROR`, e); } finally { await service.discard(id); await service.close(); }
}
process.exit(0);
