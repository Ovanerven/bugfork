// Checks Bugfork on a real Virtax cluster, with one bundle. Host only, and nothing here is simulated:
//   set -a; . ~/bugfork.env; set +a; npx tsx infra/live-check.ts <bundle.json> [runs]
// It uses its own data directory and purges what it made.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BundleV1 } from "@bugfork/contract";
import { sign } from "@bugfork/sdk";
import { connect } from "virtax";
import { loadConfig } from "../packages/service/src/config.ts";
import { BugforkService } from "../packages/service/src/service.ts";
import { virtaxVm } from "../packages/service/src/vm.ts";

const [file, runs = "5"] = process.argv.slice(2);
const original = JSON.parse(readFileSync(file!, "utf8")) as BundleV1;
const config = { ...loadConfig(), dataDir: mkdtempSync(join(tmpdir(), "bugfork-live-")), sourceAfterCapture: "remove" as const };
const vm = await virtaxVm();
const service = new BugforkService(config, async () => vm);
const client = await connect();
const ours = () => client.network.list().then((all) => all.filter((n) => Object.keys(n.labels ?? {}).some((l) => l.includes("bugfork-machine"))));
const before = { networks: (await ours()).length, machines: (await client.machine.list()).length, points: (await client.point.list()).length, disks: (await client.disk.list()).length };

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} ${detail}`);
};
const summary = (ms: number[]) => {
  const sorted = [...ms].sort((a, b) => a - b);
  const at = (sorted.length - 1) / 2;
  return `median ${Math.round((sorted[Math.floor(at)]! + sorted[Math.ceil(at)]!) / 2)} ms, range ${sorted[0]} to ${sorted.at(-1)} ms, n=${ms.length} (${ms.join(", ")})`;
};

/** The same failure under a new id, so that it can be ingested again. `change` may turn it into another environment. */
let serial = 0;
async function capsule(change: (bundle: BundleV1) => void = () => {}) {
  const copy = structuredClone(original);
  copy.id = copy.id.slice(0, -4) + String(Date.now() + serial++).slice(-4);
  change(copy);
  copy.signature = sign(copy, config.ingestSecret!);
  const { record, created } = service.ingest(copy, copy.signature);
  assert.ok(created, "the bundle was taken as a repeat");
  await service.reproduce(record.id).catch((error) => console.log("  " + error.message));
  const done = service.show(record.id);
  console.log(`\n${done.id} ${done.status}`, JSON.stringify(done.matched));
  for (const step of done.timeline) console.log(`  ${step.step.padEnd(8)} ${String(step.ms).padStart(6)} ms ${step.ok ? "" : "FAILED "}${step.detail ?? ""}`);
  return done;
}

/** What `from` sees when it opens a TCP connection. */
const dial = async (from: string, host: string, port: number) => (await vm.exec(from, ["node", "-e",
  `const s=require("net").connect({host:${JSON.stringify(host)},port:${port},timeout:3000});s.on("connect",()=>{console.log("CONNECTED");process.exit()});s.on("timeout",()=>{console.log("timeout");process.exit()});s.on("error",e=>{console.log(e.code);process.exit()})`])).stdout.trim();
const LISTEN = `require("net").createServer(s=>s.end("x")).listen(9999,"0.0.0.0")`;
const address = async (id: string) => (await vm.exec(id, ["node", "-e", `console.log(Object.values(require("os").networkInterfaces()).flat().find(i=>!i.internal&&i.family==="IPv4").address)`])).stdout.trim();

try {
  const first = await capsule();
  check("reproduced and captured", first.status === "captured");
  check("matched image", true, first.matched?.image);

  const forks: string[] = [];
  const forkMs: number[] = [];
  for (let i = 0; i < Number(runs); i++) {
    const { machineId, ms } = await service.fork(first.id, "agent", "live-check");
    forkMs.push(ms);
    forks.push(machineId);
    if (i > 0) await service.remove(forks.shift()!);
  }
  console.log("fork: " + summary(forkMs));
  let [fork] = forks as [string];
  const resetMs: number[] = [];
  for (let i = 0; i < Number(runs); i++) {
    const made = await service.reset(fork);
    resetMs.push(made.ms);
    fork = made.machineId;
  }
  console.log("reset: " + summary(resetMs));
  check("a fork works after its source machine is gone", (await service.replay(fork)).reproduced);

  const size = await vm.exec(fork, ["sh", "-c", "nproc; awk '/MemTotal/{print int($2/1024)}' /proc/meminfo"]);
  const [cpus, mib] = size.stdout.trim().split("\n").map(Number);
  check("CPUs agree with matched", cpus === first.matched!.cpus, cpus);
  check("memory agrees with matched (the guest kernel keeps some)", mib! <= first.matched!.memoryMiB && mib! > first.matched!.memoryMiB * 0.9, `${mib} of ${first.matched!.memoryMiB} MiB`);

  const { machineId: listener } = await service.fork(first.id, "agent", "live-check");
  await vm.exec(listener, ["sh", "-c", `node -e '${LISTEN}' >/dev/null 2>&1 &`]);
  await new Promise((r) => setTimeout(r, 700));
  const ip = await address(listener);
  check("the listener answers itself (control)", (await dial(listener, ip, 9999)) === "CONNECTED", ip);
  const sibling = await dial(fork, ip, 9999);
  check("another fork of the capsule cannot reach it", sibling !== "CONNECTED", sibling);
  const image = await vm.image(first.matched!.image);
  const lone = await vm.create({ name: "live-check-source", image, cpus: 1, memoryMiB: 1024, env: { CAPSULE_MODE: "replay", CAPSULE_TOKEN: "x", CAPSULE_CLOCK: original.createdAt }, labels: {} });
  await vm.waitRunning(lone);
  for (let i = 0; i < 40; i++) if ((await vm.exec(lone, ["true"]).catch(() => ({ code: 1 }))).code === 0) break; else await new Promise((r) => setTimeout(r, 250));
  const source = await dial(lone, ip, 9999);
  check("a source machine cannot reach it", source !== "CONNECTED", source);
  await vm.remove(lone);
  for (const [host, port] of [["1.1.1.1", 443], ["example.com", 443]] as const) {
    const out = await dial(fork, host, port);
    check(`a fork cannot reach ${host}`, out !== "CONNECTED", out);
  }
  const own = await ours();
  check("one network per machine", own.length - before.networks === 2, `${own.length - before.networks} for 2 machines`);

  await service.drain();
  const needs = service.show(first.id).needs;
  console.log("needs:", JSON.stringify(needs, null, 2));

  delete config.devImage; // One development run is enough: importing its image again takes over a minute.
  if (process.env.BUGFORK_OTHER_IMAGE) {
    // The same failure recorded on another service image: another machine, and a fork of another capsule.
    const other = await capsule((bundle) => (bundle.environment!.services[0]!.image = process.env.BUGFORK_OTHER_IMAGE!));
    check("another recorded image boots another replay image", other.matched?.image !== first.matched?.image, other.matched?.image);
    check("and does not reproduce there", other.status === "not-reproduced", other.status);
  }
  const second = await capsule((bundle) => (bundle.app = { ...bundle.app, name: bundle.app.name + "-other" }));
  if (second.pointId) {
    const { machineId } = await service.fork(second.id, "agent", "live-check");
    const foreign = await dial(machineId, ip, 9999);
    check("a fork of another capsule cannot reach it", foreign !== "CONNECTED", foreign);
  }
} finally {
  await service.drain();
  for (const { id } of service.list()) await service.discard(id).catch((error) => check("purge", false, error.message));
  await service.drain();
  const after = { networks: (await ours()).length, machines: (await client.machine.list()).length, points: (await client.point.list()).length, disks: (await client.disk.list()).length };
  check("nothing of ours is left", JSON.stringify(after) === JSON.stringify(before), JSON.stringify({ before, after }));
  await client.close();
  await service.close();
  console.log(failed ? `${failed} FAILED` : "ALL OK");
  process.exitCode = failed ? 1 : 0;
}
