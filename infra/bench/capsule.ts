// The capsule of one benchmark bug on the Bugfork host. The storage pool has no room for 20 of them at the same time, so
// each failure is saved once and its capsule is made again just before a pair, outside the timed part. Host only:
//   set -a; . ~/bench.env; set +a; npx tsx infra/bench/capsule.ts save | make <bug> | drop
// save: writes the bundle of every capsule in BUGFORK_DATA_DIR to ~/bench-bundles/<bug>.json, then removes the capsules.
// make: removes the capsule that is there and makes the one of this bug, with its control runs.
// drop: removes the capsule that is there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { loadConfig } from "../../packages/service/src/config.ts";
import { BugforkService } from "../../packages/service/src/service.ts";
import { virtaxVm } from "../../packages/service/src/vm.ts";

const [command, name] = process.argv.slice(2);
const saved = homedir() + "/bench-bundles/";
const bugs = JSON.parse(readFileSync(new URL("bugs.json", import.meta.url), "utf8")) as { bug: string; app: string }[];
const vx = (...args: string[]) => JSON.parse(execFileSync("vx", ["--json", ...args], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "inherit"] }));
const list = (kind: string) => { const all = vx(kind, "list"); return (Array.isArray(all) ? all : Object.values(all).find(Array.isArray)) as any[]; };
/** Virtax keeps 160 segments of 64 MiB for new disks: below that, every write in a fork waits without end. */
const room = () => Math.floor(vx("node", "list").members.find((m: any) => m.poolFree !== undefined).poolFree / (1 << 26)) - 160;

const from = name && existsSync(saved + name + ".json") ? JSON.parse(readFileSync(saved + name + ".json", "utf8")) : undefined;
if (command === "make") assert.ok(from, `no saved failure for ${name}`);
const config = loadConfig();
if (from?.dev) {
  const url = new URL(`../../apps/bugs/${name}/bug.json`, import.meta.url);
  const { prod, dev } = JSON.parse(readFileSync(url, "utf8"));
  Object.assign(config, {
    appImage: from.prod, devImage: from.dev,
    replayImages: new Map([[prod.recorded, from.prod], [dev.recorded, from.dev]].filter(([recorded]) => recorded) as [string, string][]),
    ...(dev.memoryMiB ? { devMemoryMiB: dev.memoryMiB, maxMemoryMiB: Math.max(4096, dev.memoryMiB) } : {}),
  });
}
delete (config as { webhook?: unknown }).webhook;
const vm = await virtaxVm();
const service = new BugforkService(config, async () => vm);

for (const record of service.list()) {
  if (command === "save" && record.status === "captured") {
    const bug = bugs.find((b) => b.app === record.bundle.app.name)?.bug;
    assert.ok(bug, `no bug for ${record.bundle.app.name}`);
    const control = record.needs?.controls.find((c) => c.name === "dev-environment");
    const dev = control?.detail?.match(/ on (\S+), \d+ CPUs/)?.[1] ?? record.matched!.image; // The developer has the same image, or only more memory.
    mkdirSync(saved, { recursive: true, mode: 0o700 });
    const own = existsSync(new URL(`../../apps/bugs/${bug}/bug.json`, import.meta.url));
    writeFileSync(`${saved}${bug}.json`, JSON.stringify({ bundle: record.bundle, needs: record.needs?.verdict, ...(own && { prod: record.matched!.image, dev }) }), { mode: 0o600 });
    console.log("saved", bug, record.matched!.image, dev);
  }
  await service.discard(record.id);
}
if (command === "make") {
  // The images of this capsule. The ones imported now are only needed while it is made.
  const images = [config.appImage, config.devImage, ...config.replayImages?.values() ?? []].filter(Boolean);
  const before = new Set(list("disk").map((d) => d.id));
  // The diagnosis of rsshub gives a fork 8 GB. With less room than this, writes hang and a step only ends at its time limit.
  const need = name === "rsshub" ? 120 : 60, had = room();
  assert.ok(had >= need, `only ${had} segments of the pool are free, and ${name} needs ${need}`);
  const id = service.ingest(from.bundle, from.bundle.signature, { alone: true }).record.id;
  await service.reproduce(id);
  await service.drain();
  const { status, needs, timeline, diagnosis } = service.show(id);
  assert.equal(status, "captured");
  if (from.needs) assert.equal(needs?.verdict, from.needs, "the control runs say something else than before");
  const used = JSON.stringify([list("point"), list("machine")]);
  for (const disk of list("disk")) {
    if (!before.has(disk.id) && !used.includes(disk.id) && images.includes(disk.says?.image)) execFileSync("vx", ["disk", "remove", disk.id], { stdio: "ignore" });
  }
  const ms: Record<string, number> = {}, diagnose = timeline.find((s) => s.step === "diagnose");
  for (const step of timeline) ms[step.step] = (ms[step.step] ?? 0) + step.ms;
  console.log(JSON.stringify({ id, needs: needs?.verdict, diagnosis: diagnosis && diagnose?.detail, diagnose: diagnose && { ok: diagnose.ok, detail: diagnose.detail }, ms, roomBefore: had, room: room() }));
}
await service.close();
process.exit(0);
