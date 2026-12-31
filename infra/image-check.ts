// Checks on a real cluster that imported images are kept and stray image disks go, and nothing else. Host only:
//   set -a; . ~/bugfork.env; set +a; npx tsx infra/image-check.ts <bundle.json>
// Runs one bundle twice, discarding the capsule in between, with the development image as the control run.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BundleV1 } from "@bugfork/contract";
import { sign } from "@bugfork/sdk";
import { connect } from "virtax";
import { loadConfig } from "../packages/service/src/config.ts";
import { BugforkService } from "../packages/service/src/service.ts";
import { virtaxVm } from "../packages/service/src/vm.ts";

const original = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as BundleV1;
const config = { ...loadConfig(), dataDir: mkdtempSync(join(tmpdir(), "bugfork-image-")) };
const vm = await virtaxVm();
const service = new BugforkService(config, async () => vm);
const client = await connect();
const imports = (o: object = {}) => client.disk.list({ labels: { "bugfork-import": "true" }, ...o });
const names = (disks: { id: string }[]) => disks.map((d) => d.id).join(" ") || "none";
let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => (ok || failed++, console.log(`${ok ? "ok  " : "FAIL"} ${name} ${detail}`));

try {
  for (const round of [1, 2]) {
    const copy = structuredClone(original);
    copy.id = copy.id.slice(0, -4) + String(Date.now()).slice(-4);
    copy.signature = sign(copy, config.ingestSecret!);
    const { id } = service.ingest(copy, copy.signature).record;
    await service.reproduce(id);
    const { machineId } = await service.fork(id, "agent", "image-check");
    const unused = await imports({ unused: true, frozen: false });
    const used = new Set((await client.machine.list()).flatMap((m) => JSON.stringify(m).match(/dsk_[0-9a-f]+/g) ?? []));
    const points = new Set((await client.point.list()).flatMap((p) => JSON.stringify(p).match(/dsk_[0-9a-f]+/g) ?? []));
    check("no unused import is a machine's or a point's disk", !unused.some((d) => used.has(d.id) || points.has(d.id)), names(unused));
    await service.drain();
    const record = service.show(id);
    console.log(`round ${round}: ${record.status}, ${record.needs?.verdict}`);
    for (const s of record.timeline) console.log(`  ${s.step.padEnd(8)} ${String(s.ms).padStart(6)} ms ${s.detail ?? ""}`);
    if (round === 2) {
      const stray = await vm.image(record.matched!.image);
      check("a new import without a machine is listed as unused", (await imports({ unused: true, frozen: false })).some((d) => d.id === stray.disk), stray.disk);
      await vm.removeStrayImages();
      check("the sweep leaves it for 30 minutes", (await imports()).some((d) => d.id === stray.disk));
      await vm.removeStrayImages(Date.now() + 31 * 60_000);
      check("and removes it after that", !(await imports()).some((d) => d.id === stray.disk));
      check("the fork still shows the failure after the sweep", (await service.replay(machineId)).reproduced);
      check("and the point can still be forked", (await service.replay((await service.fork(id, "agent", "image-check")).machineId)).reproduced);
    }
    await service.discard(id);
  }
  console.log("kept:", (await client.disk.list()).filter((d) => d.labels?.["bugfork-kept"]).length, "disks");
} finally {
  await service.drain();
  for (const { id } of service.list()) await service.discard(id).catch(() => {});
  await client.close();
  await service.close();
  console.log(failed ? `${failed} FAILED` : "ALL OK");
  process.exitCode = failed ? 1 : 0;
}
