// Checks on a real cluster what a burst, a purge and a crash leave behind. Host only:
//   set -a; . ~/bugfork.env; set +a; npx tsx infra/crash-check.ts <bundle.json>
// The bundle's recorded images need an entry in BUGFORK_REPLAY_IMAGES.
import { fork } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BundleV1 } from "@bugfork/contract";
import { sign } from "@bugfork/sdk";
import { connect } from "virtax";
import { loadConfig } from "../packages/service/src/config.ts";
import { BugforkService } from "../packages/service/src/service.ts";
import { virtaxVm } from "../packages/service/src/vm.ts";

const [file, victim] = process.argv.slice(2);
const original = JSON.parse(readFileSync(file!, "utf8")) as BundleV1;
const vm = await virtaxVm();
const open = (dataDir = mkdtempSync(join(tmpdir(), "bugfork-crash-"))) => new BugforkService({ ...loadConfig(), dataDir }, async () => vm);
let serial = 1000;
const bundle = () => {
  const copy = structuredClone(original);
  copy.id = copy.id.slice(0, -4) + String(++serial);
  copy.signature = sign(copy, process.env.BUGFORK_INGEST_SECRET!);
  return copy;
};
const ingest = (service: BugforkService) => {
  const next = bundle();
  return service.ingest(next, next.signature);
};

if (victim) {
  // The process that is killed: it says when the machine is up, then goes on.
  const service = open(victim);
  await service.reproduce(ingest(service).record.id, { done: (step) => step.step === "boot" && process.send!("booted") });
} else {
  const client = await connect();
  const list = async () => ({
    machines: (await client.machine.list()).map((m) => m.id), points: (await client.point.list()).map((p) => p.id),
    networks: (await client.network.list()).map((n) => n.id),
    disks: (await client.disk.list()).filter((d) => !d.labels?.["bugfork-kept"]).map((d) => d.id),
  });
  const before = await list();
  const left = async () => Object.entries(await list()).flatMap(([kind, ids]) => ids.filter((id) => !(before[kind as keyof typeof before] as string[]).includes(id)).map((id) => `${kind}:${id}`));
  let failed = 0;
  const check = (name: string, ok: boolean, detail: unknown = "") => (ok || failed++, console.log(`${ok ? "ok  " : "FAIL"} ${name} ${detail}`));

  const burst = open();
  // As the server does it: a new capsule is queued right after its ingest, before the next error is taken.
  const running: Promise<unknown>[] = [];
  const fresh = Array.from({ length: 25 }, () => {
    const taken = ingest(burst);
    if (taken.created) running.push(burst.reproduce(taken.record.id));
    return taken;
  }).filter((t) => t.created);
  await Promise.all(running);
  const all = burst.list();
  check("25 equal errors give one rebuild", fresh.length === 1 && all.length === 1 && all[0]!.status === "captured", `${all.length} capsule, ${all[0]!.occurrences?.count} occurrences, ${(await left()).filter((l) => l.startsWith("points")).length} point`);

  // Wait until the control run on the developer's image has a machine of its own.
  const control = async () => (await client.machine.list()).some((m) => m.name?.startsWith(`${all[0]!.id}-control-`));
  for (let i = 0; i < 100 && !(await control()); i++) await new Promise((r) => setTimeout(r, 100));
  check("a control run has its machine", await control());
  await burst.discard(all[0]!.id);
  await burst.drain();
  check("a purge during a control run leaves nothing", (await left()).length === 0, (await left()).join(" "));

  const dir = mkdtempSync(join(tmpdir(), "bugfork-crash-"));
  const child = fork(new URL(import.meta.url), [file!, dir], { execArgv: process.execArgv, stdio: ["ignore", "inherit", "inherit", "ipc"] });
  await new Promise((done) => child.once("message", done));
  child.kill("SIGKILL");
  await new Promise((done) => child.once("exit", done));
  check("the killed process left its machine", (await left()).some((l) => l.startsWith("machines")), (await left()).join(" "));
  const next = open(dir);
  await next.resume();
  await next.drain();
  const [record] = next.list();
  check("the next process marks the capsule as failed", record!.status === "failed", record!.timeline.at(-1)?.detail);
  check("and removes its machine", (await left()).length === 0, (await left()).join(" "));
  for (const { id } of next.list()) await next.discard(id);
  await client.close();
  console.log(failed ? `${failed} FAILED` : "ALL OK");
  process.exitCode = failed ? 1 : 0;
}
await vm.close();
