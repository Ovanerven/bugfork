import { readFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, posix } from "node:path";
import type { BundleV1 } from "@bugfork/contract";

export type Machine = NonNullable<NonNullable<BundleV1["environment"]>["machine"]>;
interface Host { cpus: number; memory: number; arch: string }

const MIB = 1024 * 1024;

/** "0-2,8" is 4 CPUs. */
function count(list: string | undefined): number | undefined {
  if (!list || !/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(list)) return undefined;
  return list.split(",").reduce((sum, range) => {
    const [from, to = from] = range.split("-").map(Number);
    return sum + to! - from! + 1;
  }, 0);
}

/**
 * The limits this process really has: cgroup v2, then v1, and never more than the host. A parent group's limit
 * counts too. What cannot be known is left out. `root` holds proc/ and sys/ and is replaced in tests.
 */
export function machineFacts(
  root = "/",
  host: Host = { cpus: os.cpus().length, memory: os.totalmem(), arch: process.arch },
): Machine {
  const read = (path: string) => {
    try { return readFileSync(path, "utf8").trim(); }
    catch { return undefined; }
  };
  const groups = new Map<string, string>();
  for (const line of read(join(root, "proc/self/cgroup"))?.split("\n") ?? []) {
    const [, names, path] = /^\d+:([^:]*):(.*)$/.exec(line) ?? [];
    // v2 has one group without a name. posix.join keeps "/../x" inside the mount.
    if (path) for (const name of names!.split(",")) groups.set(name, posix.join("/", path));
  }

  /** The tightest limit from the process's group up to the mount. In a container the full path is often not visible. */
  function tightest(controller: string, limit: (dir: string) => number | undefined): number | undefined {
    const mount = join(root, "sys/fs/cgroup", controller);
    let found: number | undefined;
    for (let path = groups.get(controller) ?? "/"; ; path = dirname(path)) {
      const value = limit(join(mount, path));
      if (value !== undefined && value > 0) found = Math.min(found ?? Infinity, value);
      if (path === "/") return found;
    }
  }
  const amount = (value: string | undefined) => value && /^\d+$/.test(value) ? Number(value) : undefined;

  const quota = tightest("", dir => {
    const [max, period] = read(join(dir, "cpu.max"))?.split(" ") ?? [];
    return Number(max) / Number(period) || undefined; // "max" means no limit.
  }) ?? tightest("cpu", dir => // v1 writes -1 for no limit.
    Number(read(join(dir, "cpu.cfs_quota_us"))) / Number(read(join(dir, "cpu.cfs_period_us"))) || undefined);
  const memory = tightest("", dir => amount(read(join(dir, "memory.max"))))
    ?? tightest("memory", dir => amount(read(join(dir, "memory.limit_in_bytes")))); // A huge number means no limit.
  const allowed = count(/^Cpus_allowed_list:\s*(\S+)/m.exec(read(join(root, "proc/self/status")) ?? "")?.[1]);

  const least = (...values: (number | undefined)[]) => Math.min(...values.filter(v => v !== undefined && v > 0) as number[]);
  const cpus = Math.round(least(host.cpus, allowed, quota) * 100) / 100;
  const memoryMiB = Math.floor(least(host.memory, memory) / MIB);
  return {
    ...(cpus > 0 && Number.isFinite(cpus) && { cpus }),
    ...(memoryMiB > 0 && Number.isFinite(memoryMiB) && { memoryMiB }),
    ...((host.arch === "x64" || host.arch === "arm64") && { arch: host.arch }),
  };
}
