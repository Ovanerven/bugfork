// One bug from apps/bugs on a real Virtax cluster, end to end, with nothing simulated. Host only, after build.sh:
//   set -a; . ~/bugfork.env; set +a; npx tsx infra/live-bug.ts <name> [runs] [--keep]
// Production is a container with 2 CPUs and 1 GiB, or a Virtax machine when bug.json says needsVm.
// --keep leaves the capsule in BUGFORK_DATA_DIR for `bugfork serve`. The result goes to infra/runs/<name>.json.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BundleV1 } from "@bugfork/contract";
import { sign } from "@bugfork/sdk";
import { loadConfig } from "../packages/service/src/config.ts";
import { waitHealthy } from "../packages/service/src/guest.ts";
import { BugforkService } from "../packages/service/src/service.ts";
import { virtaxVm } from "../packages/service/src/vm.ts";

/** `recorded` is what the bundle says production ran; an operator maps it to the replay image. Without it there is one image. */
interface Env { image: string; recorded?: string; docker?: string[]; memoryMiB?: number }
const [name, count = "5"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const keep = process.argv.includes("--keep");
const dir = new URL(`../apps/bugs/${name}/`, import.meta.url);
const bug = JSON.parse(readFileSync(new URL("bug.json", dir), "utf8")) as { status: number; needsVm?: boolean; prod: Env; dev: Env };
const registry = process.env.BUGFORK_REGISTRY!; // <HOST_IP>:5000
assert.ok(registry, "BUGFORK_REGISTRY is not set");

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", maxBuffer: 1 << 26 }).trim();
/** The cluster pulls from the registry by the host's address, docker pushes to it by loopback. */
const publish = (image: string) => {
  const digest = docker("image", "inspect", "-f", "{{.Id}}", image).slice(7, 19);
  const path = `bugs/${image.replace(":", "-")}:${digest}`;
  docker("tag", image, `localhost:5000/${path}`);
  docker("push", "-q", `localhost:5000/${path}`);
  return `${registry}/${path}`;
};
const images = { prod: publish(bug.prod.image), dev: publish(bug.dev.image) };

const config = {
  ...loadConfig(),
  ...(keep ? {} : { dataDir: mkdtempSync(join(tmpdir(), "bugfork-bug-")) }),
  replayImages: new Map((["prod", "dev"] as const).flatMap((role) => (bug[role].recorded ? [[bug[role].recorded, images[role]] as const] : []))),
  appImage: images.prod,
  devImage: images.dev,
  ...(bug.dev.memoryMiB ? { devMemoryMiB: bug.dev.memoryMiB, maxMemoryMiB: Math.max(4096, bug.dev.memoryMiB) } : {}),
};
delete (config as { webhook?: unknown }).webhook;
const vm = await virtaxVm();
const service = new BugforkService(config, async () => vm);
const trigger = new URL("trigger.mjs", dir).pathname;

/** The production stand-in fails for real, and the SDK inside it writes the bundle. */
async function fail(): Promise<BundleV1> {
  const read = `const fs=require("fs");const f=fs.readdirSync("/captures").filter(f=>f.startsWith("cap_"));if(f.length!==1)throw new Error(f.length+" bundles");process.stdout.write(fs.readFileSync("/captures/"+f[0]))`;
  if (bug.needsVm) {
    const id = await vm.create({ name: `production-${name}`, image: await vm.image(images.prod), cpus: 2, memoryMiB: bug.prod.memoryMiB!, env: {}, labels: {} });
    try {
      await vm.waitRunning(id);
      await waitHealthy(vm, id, 8080, 120);
      const fired = await vm.exec(id, ["node", "-", "http://127.0.0.1:8080"], { input: readFileSync(trigger, "utf8") });
      console.log(fired.stdout.trim(), fired.stderr.trim());
      assert.equal(fired.code, 0, "trigger.mjs did not get the failure");
      await new Promise((r) => setTimeout(r, 1500));
      return JSON.parse((await vm.exec(id, ["node", "-e", read])).stdout) as BundleV1;
    } finally {
      await vm.remove(id);
    }
  }
  const container = `production-${name}`;
  spawnSync("docker", ["rm", "-f", container]);
  docker("run", "-d", "--name", container, "--cpus", "2", "--memory", "1g", "-p", "127.0.0.1::8080", ...(bug.prod.docker ?? []), bug.prod.image);
  try {
    const base = "http://" + docker("port", container, "8080");
    for (const until = Date.now() + 60_000; !(await fetch(base + "/__capsule/health").then((r) => r.ok, () => false)); await new Promise((r) => setTimeout(r, 200))) assert.ok(Date.now() < until, "production did not start");
    console.log(execFileSync(process.execPath, [trigger, base], { encoding: "utf8" }).trim());
    await new Promise((r) => setTimeout(r, 1500));
    return JSON.parse(docker("exec", container, "node", "-e", read)) as BundleV1;
  } finally {
    docker("rm", "-f", "-v", container);
  }
}

const spread = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1), values };
};
let id: string | undefined;
try {
  const { signature: _, ...unsigned } = await fail();
  const bundle = { ...unsigned, signature: sign(unsigned as BundleV1, config.ingestSecret!) } as BundleV1;
  console.log(bundle.error.stack, "\n", JSON.stringify(bundle.environment));
  id = service.ingest(bundle, bundle.signature).record.id;
  await service.reproduce(id);
  const record = () => service.show(id!);
  for (const step of record().timeline) console.log(`  ${step.step.padEnd(8)} ${String(step.ms).padStart(6)} ms ${step.detail ?? ""}`);
  assert.equal(record().status, "captured");
  await service.drain();
  console.log("needs", JSON.stringify(record().needs));

  const forks: number[] = [];
  const resets: number[] = [];
  let machine = "";
  for (let i = 0; i < Number(count); i++) {
    if (machine) await service.remove(machine);
    const made = await service.fork(id, "agent", "live-bug");
    machine = made.machineId;
    forks.push(made.ms);
  }
  for (let i = 0; i < Number(count); i++) {
    const made = await service.reset(machine);
    machine = made.machineId;
    resets.push(made.ms);
  }
  const again = await service.replay(machine);
  const fixes: Record<string, unknown> = {};
  for (const file of ["upstream.patch", "fix.patch"]) {
    if (!existsSync(new URL(file, dir))) continue;
    machine = (await service.reset(machine)).machineId;
    await service.apply(machine, readFileSync(new URL(file, dir), "utf8"));
    const { passed, status, ms, steps } = await service.verify(machine);
    fixes[file] = { passed, status, ms, steps };
  }
  await service.remove(machine);
  const { status, matched, needs, timeline } = record();
  const result = {
    bug: name, at: new Date().toISOString(), error: bundle.error, environment: bundle.environment, trail: bundle.trail.length,
    status, matched, needs, timeline: timeline.filter((s) => !["fork", "reset"].includes(s.step)),
    fork: spread(forks), reset: spread(resets), replayInFork: { status: again.status, reproduced: again.reproduced }, fixes,
  };
  mkdirSync(new URL("runs/", import.meta.url), { recursive: true });
  writeFileSync(new URL(`runs/${name}.json`, import.meta.url), JSON.stringify(result, null, 2).replaceAll(registry, "<registry>") + "\n");
  console.log(JSON.stringify({ fork: result.fork, reset: result.reset, again: result.replayInFork, fixes }, null, 1));
  if (keep) console.log("kept " + id);
} finally {
  await service.drain();
  if (id && !keep) await service.discard(id);
  await service.close();
}
