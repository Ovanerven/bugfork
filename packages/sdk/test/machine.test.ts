import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { machineFacts } from "../src/machine.ts";
import { verify } from "../src/index.ts";
import { ctx, failure, options, sdk } from "./fixture.ts";

const GIB = 1024 ** 3;
const host = { cpus: 16, memory: 64 * GIB, arch: "x64" };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function files(entries: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "bugfork-machine-"));
  roots.push(root);
  for (const [path, content] of Object.entries(entries)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content + "\n");
  }
  return root;
}
const facts = (entries: Record<string, string>, on = host) => machineFacts(files(entries), on);

it("reads the cgroup v2 limits of a container", () => {
  expect(facts({
    "proc/self/cgroup": "0::/",
    "sys/fs/cgroup/cpu.max": "150000 100000",
    "sys/fs/cgroup/memory.max": String(512 * 1024 ** 2),
  })).toEqual({ cpus: 1.5, memoryMiB: 512, arch: "x64" });
});

it("uses the tightest limit of the group and its parents", () => {
  expect(facts({
    "proc/self/cgroup": "0::/kubepods/pod1/app",
    "sys/fs/cgroup/kubepods/pod1/cpu.max": "200000 100000",
    "sys/fs/cgroup/kubepods/pod1/memory.max": String(GIB),
    "sys/fs/cgroup/kubepods/pod1/app/cpu.max": "max 100000",
    "sys/fs/cgroup/kubepods/pod1/app/memory.max": String(2 * GIB),
  })).toEqual({ cpus: 2, memoryMiB: 1024, arch: "x64" });
});

it("finds the limit when the host's group path is not visible in the container", () => {
  expect(facts({
    "proc/self/cgroup": "0::/system.slice/docker-abc.scope",
    "sys/fs/cgroup/cpu.max": "50000 100000", "sys/fs/cgroup/memory.max": "max",
  })).toEqual({ cpus: 0.5, memoryMiB: 65536, arch: "x64" });
});

it("falls back to cgroup v1, also beside an empty v2 group", () => {
  expect(facts({
    "proc/self/cgroup": "9:memory:/docker/abc\n4:cpu,cpuacct:/docker/abc\n0::/docker/abc",
    "sys/fs/cgroup/cpu/cpu.cfs_quota_us": "300000", "sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000",
    "sys/fs/cgroup/memory/memory.limit_in_bytes": String(2 * GIB),
  })).toEqual({ cpus: 3, memoryMiB: 2048, arch: "x64" });
});

it("treats no limit, in v1 and v2, as the host's size", () => {
  const all = { cpus: 16, memoryMiB: 65536, arch: "x64" };
  expect(facts({ "sys/fs/cgroup/cpu.max": "max 100000", "sys/fs/cgroup/memory.max": "max" })).toEqual(all);
  expect(facts({
    "proc/self/cgroup": "9:memory:/\n4:cpu,cpuacct:/",
    "sys/fs/cgroup/cpu/cpu.cfs_quota_us": "-1", "sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000",
    "sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712",
  })).toEqual(all);
  expect(facts({})).toEqual(all);
});

it("counts the CPUs the process may run on", () => {
  const status = { "proc/self/status": "Name:\tnode\nCpus_allowed_list:\t0-1,4\nMems_allowed_list:\t0" };
  expect(facts(status).cpus).toBe(3);
  expect(facts({ ...status, "sys/fs/cgroup/cpu.max": "100000 100000" }).cpus).toBe(1);
});

it("leaves out what cannot be known", () => {
  expect(facts({ "proc/self/cgroup": "garbage", "sys/fs/cgroup/cpu.max": "" }, { cpus: 0, memory: 0, arch: "riscv64" })).toEqual({});
});

it("adds the machine to a signed bundle, with and without an environment provider", async () => {
  const c = sdk();
  const plain = await c.capture(failure(), ctx);
  expect(plain!.environment).toEqual({ services: [], machine: machineFacts() });
  expect(verify(plain!, options.ingestSecret)).toBe(true);
  c.environment(() => ({ services: [{ name: "redis", image: "redis:7" }], machine: { cpus: 4 } }));
  const known = await c.capture(failure(), ctx);
  expect(known!.environment).toEqual({ services: [{ name: "redis", image: "redis:7" }], machine: { ...machineFacts(), cpus: 4 } });
});
