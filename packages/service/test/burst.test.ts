// Repeats of one bug share one machine. All on the fake control plane.
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleV1, CapsuleStatus } from "@bugfork/contract";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { BugforkService } from "../src/service.ts";
import type { Vm } from "../src/vm.ts";
import { fixture, harness, SECRET, signed, type Harness, type Options } from "./harness.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const DEAD = spawnSync(process.execPath, ["-e", ""]).pid;

let h: Harness | undefined;
let release = () => {};
afterEach(async () => {
  release();
  await h?.close();
  h = undefined;
  release = () => {};
});

const bundle = (name: string, change: (b: BundleV1) => void = () => {}) =>
  signed((b) => {
    b.id = `cap_${name}`;
    change(b);
  });
/** A different bug. The fake app tells them apart by the trigger's path. */
const bug = (name: string, change: (b: BundleV1) => void = () => {}) =>
  bundle(name, (b) => {
    b.error.fingerprint = `fp-${name}`;
    b.trigger.path = `/api/${name}`;
    change(b);
  });

/** Holds every new machine before it runs, until `release()`. */
function gated(options: Options = {}): Options {
  const gate = new Promise<void>((open) => (release = open));
  return {
    ...options,
    wrap: (vm) => {
      const real = vm.waitRunning.bind(vm);
      vm.waitRunning = async (id) => {
        await gate;
        await real(id);
      };
      return vm;
    },
  };
}

/** Machines asked for to rebuild a failure, without the forks and control runs that follow. */
const booted = () => h!.creates().filter((c) => JSON.stringify(c).includes('-source"'));
const count = (id: string) => h!.service.show(id).occurrences?.count;
const stored = (id: string) => h!.service.store.get(id)!;
const onDisk = () =>
  readdirSync(h!.dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
const shift = (id: string, by: number) =>
  h!.service.store.update(id, (s) => {
    for (const step of s.record.timeline) step.startedAt = new Date(Date.parse(step.startedAt) - by).toISOString();
  });
/** The id of the capsule that took this bundle, without running anything. */
const takenBy = (b: BundleV1) => h!.service.ingest(b, b.signature).record.id;

describe("repeats", () => {
  it("makes one machine and one point of 25 equal errors sent at once, and finds it by every id", async () => {
    h = await harness();
    const bundles = Array.from({ length: 25 }, (_, i) => bundle(`same${i}`));
    const answers = await Promise.all(bundles.map((b) => h!.ingest(b)));
    await h.service.drain();

    expect(answers.map((a) => a.status).sort()).toEqual([...Array(24).fill(200), 202]);
    const [record] = h.service.list();
    expect(h.service.list()).toHaveLength(1);
    expect(new Set(answers.map((a) => a.body.id))).toEqual(new Set([record!.id]));
    expect(booted()).toHaveLength(1);
    expect(h.points()).toHaveLength(1);
    expect(record).toMatchObject({ status: "captured", occurrences: { count: 25 } });
    for (const { id } of bundles) {
      const answer = await h.api("GET", `/api/capsules/${id}`);
      expect(answer.body.id).toBe(record!.id);
      expect(answer.body).not.toHaveProperty("repeats");
      expect(answer.body).not.toHaveProperty("internal");
    }

    const repeat = bundles.find((b) => b.id !== record!.id)!.id;
    const made = await h.api("POST", `/api/capsules/${repeat}/forks`, { purpose: "agent", by: "claude" });
    expect(made.status).toBe(200);
    expect(h.service.show(record!.id).forks.map((f) => f.machineId)).toEqual([made.body.machineId]);
    expect(h.service.store.readAudit().filter((a) => a.action === "fork")).toMatchObject([{ capsuleId: record!.id }]);
    expect(h.service.store.readAudit().filter((a) => a.action === "ingest").at(-1)).toMatchObject({ capsuleId: record!.id, detail: "repeat, 25 so far" });
  });

  it("keeps another fingerprint, commit, app, image or size apart", async () => {
    const images = { "postgres:trixie": "registry.invalid/trixie", "postgres:bookworm": "registry.invalid/bookworm" };
    h = await harness({ env: { BUGFORK_REPLAY_IMAGES: JSON.stringify(images) } });
    const all = [
      bundle("first"),
      bug("fingerprint"),
      bundle("commit", (b) => (b.app.commit = "e4f5a6b")),
      bundle("app", (b) => (b.app.name = "other")),
      bundle("image", (b) => (b.environment = { services: [{ name: "postgres", image: "postgres:bookworm" }] })),
      bundle("cpus", (b) => (b.environment = { services: [], machine: { cpus: 1 } })),
      bundle("memory", (b) => (b.environment = { services: [], machine: { memoryMiB: 1024 } })),
    ];
    for (const b of all) await h.ingest(b);
    await h.service.drain();
    expect(h.service.list()).toHaveLength(all.length);
  });

  it("stores a bundle without a group when no environment matches, and lets the pipeline say why", async () => {
    h = await harness();
    const unmapped = (name: string) => bundle(name, (b) => (b.environment = { services: [{ name: "postgres", image: "postgres:1" }] }));
    await h.ingest(unmapped("a"));
    await h.service.drain();
    await h.ingest(unmapped("b"));
    await h.service.drain();
    expect(h.service.list().map((r) => r.status)).toEqual(["failed", "failed"]);
  });

  it("counts a delivery once, also when it was a repeat, and orders times that arrive out of order", async () => {
    h = await harness();
    const at = (minute: number) => bundle(`at${minute}`, (b) => (b.createdAt = `2026-12-01T10:${minute}:00.000Z`));
    const first = await h.captured(at(20));
    expect(first.occurrences).toEqual({ count: 1, firstAt: at(20).createdAt, lastAt: at(20).createdAt });
    for (const b of [at(20), at(30), at(30), at(10), at(25)]) await h.ingest(b);
    expect(h.service.show(first.id).occurrences).toEqual({ count: 4, firstAt: at(10).createdAt, lastAt: at(30).createdAt });
    expect(h.service.show(first.id).expiresAt).toBe(first.expiresAt);
  });

  it("counts an old record without occurrences as one", async () => {
    h = await harness();
    const { id } = await h.captured();
    h.service.store.update(id, (s) => {
      delete s.record.occurrences;
      delete s.internal.group;
    });
    await h.ingest(bundle("again"));
    expect(count(id)).toBe(2);
  });

  it("counts repeats while the pipeline runs", async () => {
    h = await harness(gated());
    await h.ingest();
    for (const status of ["building", "booting"]) {
      await expect.poll(() => stored(fixture().id).record.status).toMatch(/building|booting/);
      expect((await h.ingest(bundle(status))).status).toBe(200);
    }
    expect(count(fixture().id)).toBe(3);
    release();
    await h.service.drain();
    expect(booted()).toHaveLength(1);
  });

  it.each([
    ["failed", { role: "seed", answer: { status: 403 } }],
    ["not-reproduced", { role: "trigger", answer: { status: 200 } }],
  ] as const)("gives a %s capsule repeats for 10 minutes and none after", async (status, { role, answer }) => {
    h = await harness({ app: { request: (r) => (r.role === role ? answer : undefined) } });
    await h.ingest();
    await h.service.drain();
    expect(h.service.show(fixture().id).status).toBe(status);
    shift(fixture().id, 9 * MINUTE);
    expect(takenBy(bundle("soon"))).toBe(fixture().id);
    shift(fixture().id, 2 * MINUTE);
    expect(takenBy(bundle("late"))).toBe("cap_late");
    expect(count(fixture().id)).toBe(2);
  });

  it("gives an expired or purged capsule none", async () => {
    h = await harness();
    const first = await h.captured();
    h.service.store.update(first.id, (s) => void (s.record.expiresAt = new Date(Date.now() - 1).toISOString()));
    const second = await h.captured(bundle("second"));
    await h.service.sweep();
    expect(count(first.id)).toBe(1);
    await h.service.purge(fixture().subjects[0]!);
    await h.captured(bundle("third"));
    expect(h.service.list().map((r) => r.id).sort()).toEqual([first.id, "cap_third"].sort());
    expect(() => h!.service.show(second.id)).toThrow("no such capsule");
  });

  it("stays atomic across two processes", async () => {
    h = await harness();
    // Each child queues its pipeline and never gets a cluster, so it stays a live owner until killed.
    const script = `
      const { readFileSync } = await import("node:fs");
      const { loadConfig } = await import("./src/config.ts");
      const { BugforkService } = await import("./src/service.ts");
      const service = new BugforkService(loadConfig(), () => new Promise(() => {}));
      const bundles = JSON.parse(readFileSync(process.env.BUNDLES, "utf8"));
      process.stdin.once("data", () => {
        for (const b of bundles) {
          const { record, created } = service.ingest(b, b.signature);
          if (created) service.startReproduce(record.id);
        }
        process.stdout.write("done");
      });
      process.stdout.write("ready");`;
    const children = [0, 1].map((child) => {
      const file = join(h!.dir, `bundles-${child}.json`);
      writeFileSync(file, JSON.stringify(Array.from({ length: 40 }, (_, i) => bundle(`p${child}x${i}`, (b) => (b.app.commit = `c${i}`)))));
      return spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
        cwd: root,
        env: { PATH: process.env.PATH, BUGFORK_DATA_DIR: h!.dir, BUGFORK_INGEST_SECRET: SECRET, BUGFORK_APP_IMAGE: "app", BUNDLES: file },
        stdio: ["pipe", "pipe", "inherit"],
      });
    });
    try {
      await Promise.all(children.map((c) => once(c.stdout!, "data")));
      const done = children.map((c) => once(c.stdout!, "data"));
      for (const c of children) c.stdin!.write("go");
      await Promise.all(done);
      // 40 bugs, each met by both at about the same moment: one capsule each.
      expect(h.service.list().map((r) => r.occurrences?.count)).toEqual(Array(40).fill(2));
    } finally {
      for (const c of children) c.kill();
    }
  }, 30_000);
});

describe("the queue", () => {
  it("runs two pipelines at once, never three, and finishes them all", async () => {
    const live = new Set<string>();
    let most = 0;
    h = await harness({
      wrap: (vm) => {
        const real = { create: vm.create.bind(vm), remove: vm.remove.bind(vm) };
        return Object.assign(vm, {
          create: async (options: Parameters<Vm["create"]>[0]) => {
            const id = await real.create(options);
            most = Math.max(most, live.add(id).size);
            await new Promise((done) => setTimeout(done, 50));
            return id;
          },
          remove: async (id: string) => {
            await real.remove(id);
            live.delete(id);
          },
        });
      },
    });
    for (let i = 0; i < 6; i++) await h.ingest(bug(`e${i}`));
    expect(h.service.list().filter((r) => r.status === "received")).toHaveLength(4);
    await expect(h.service.reproduce("cap_e5")).rejects.toMatchObject({ status: 409 });
    await h.service.drain();
    expect(most).toBe(2);
    expect(h.service.list().map((r) => r.status)).toEqual(Array(6).fill("captured"));
    expect(h.service.list().filter((r) => stored(r.id).internal.owner)).toEqual([]);
  });

  it.each([
    ["purge", () => h!.service.purge("queued-subject")],
    ["expiry", () => {
      h!.service.store.update("cap_waits", (s) => void (s.record.expiresAt = new Date().toISOString()));
      return h!.service.sweep();
    }],
  ])("lets %s of a queued capsule go ahead, and boots nothing for it", async (_name, end) => {
    h = await harness(gated({ env: { BUGFORK_MAX_REBUILDS: "1" } }));
    await h.ingest(bug("runs"));
    await h.ingest(bug("waits", (b) => (b.subjects = ["queued-subject"])));
    expect((await end()).failed).toEqual([]);
    release();
    await h.service.drain();
    expect(booted()).toHaveLength(1);
    expect(h.service.store.readAudit().filter((a) => a.action === "reproduce")).toHaveLength(1);
  });

  it("takes a whole number", () => {
    expect(loadConfig({}).maxRebuilds).toBe(2);
    for (const value of ["0", "1.5", "x"]) expect(() => loadConfig({ BUGFORK_MAX_REBUILDS: value })).toThrow("BUGFORK_MAX_REBUILDS");
  });
});

describe("a repeat's data", () => {
  const repeatOf = (name: string, subject: string) =>
    bundle(name, (b) => {
      b.subjects = [subject];
      b.state.tables.tenants![0]!.name = `row of ${name}`;
    });

  it("keeps only id and subjects, and erases them for their subject without touching the capsule", async () => {
    h = await harness();
    const record = await h.captured();
    await h.ingest(repeatOf("repeat", "subject-of-repeat"));
    expect(onDisk()).not.toContain("row of repeat");
    expect(stored(record.id).internal.repeats).toEqual([{ id: "cap_repeat", subjects: ["subject-of-repeat"] }]);

    expect(await h.service.purge("subject-of-repeat")).toEqual({ purged: [], failed: [], unlinked: [record.id] });
    expect(onDisk()).not.toContain("subject-of-repeat");
    expect(() => h!.service.show("cap_repeat")).toThrow("no such capsule");
    expect(count(record.id)).toBe(2);
    await h.service.fork(record.id, "agent", "claude");
    expect(h.service.store.readAudit().filter((a) => a.action === "purge")).toMatchObject([{ capsuleId: record.id, detail: "repeats unlinked" }]);
  });

  it("erases a capsule whose bundle names the subject, and unlinks the same subject elsewhere", async () => {
    h = await harness();
    const first = await h.captured(bundle("first", (b) => (b.subjects = ["shared"])));
    await h.ingest(repeatOf("unrelated", "other"));
    const second = await h.captured(bug("second", (b) => (b.subjects = ["owner-of-second"])));
    await h.ingest(bug("second", (b) => {
      b.id = "cap_secondrepeat";
      b.subjects = ["shared"];
    }));
    expect(await h.service.purge("shared")).toEqual({ purged: [first.id], failed: [], unlinked: [second.id] });
    expect(h.service.list().map((r) => r.id)).toEqual([second.id]);
    expect(onDisk()).not.toContain("shared");
    expect(() => h!.service.show("cap_unrelated")).toThrow("no such capsule");
  });

  it.each([false, true])("is gone at expiry (cluster refuses the removal: %s)", async (refuse) => {
    h = await harness({ wrap: (vm) => (refuse ? Object.assign(vm, { removePoint: () => Promise.reject(new Error("unavailable")) }) : vm) });
    const record = await h.captured();
    await h.ingest(repeatOf("repeat", "subject-of-repeat"));
    await h.service.sweep(Date.now() + 8 * DAY);
    expect(stored(record.id).internal.repeats).toBeUndefined();
    expect(onDisk()).not.toContain("subject-of-repeat");
    expect(count(record.id)).toBe(2);
  });
});

describe("a process that dies", () => {
  /** A capsule as a dead process left it, with one machine on the cluster. */
  async function left(status: CapsuleStatus, handle: "sourceMachineId" | "doomed", pid = DEAD) {
    const { id } = h!.service.ingest(fixture(), fixture().signature).record;
    const vm = await h!.service.vm();
    const image = await vm.image("registry.invalid/app:1");
    const machine = await vm.create({ name: "left", image, cpus: 1, memoryMiB: 1024, env: {}, labels: {} });
    h!.service.store.update(id, (s) => {
      s.record.status = status;
      if (handle === "doomed") s.internal.doomed.push(machine);
      else s.internal.sourceMachineId = machine;
      s.internal.owner = { pid };
    });
    return { id, machine };
  }

  it("starts a capsule again that was only received", async () => {
    h = await harness();
    h.service.ingest(fixture(), fixture().signature);
    h.service.store.update(fixture().id, (s) => void (s.internal.owner = { pid: DEAD }));
    await h.service.resume();
    await h.service.drain();
    expect(h.service.show(fixture().id).status).toBe("captured");
    expect(stored(fixture().id).internal.owner).toBeUndefined();
  });

  it("fails an interrupted one and removes its machine", async () => {
    h = await harness();
    const { id } = await left("booting", "sourceMachineId");
    await h.service.resume();
    expect(h.service.show(id).status).toBe("failed");
    expect(h.service.show(id).timeline.at(-1)).toMatchObject({ step: "boot", ok: false });
    expect(h.machines()).toEqual([]);
    expect(stored(id).internal).toMatchObject({ doomed: [] });
    expect(stored(id).internal.sourceMachineId).toBeUndefined();
    expect(stored(id).internal.owner).toBeUndefined();
  });

  it("keeps a captured one's point and removes what was doomed", async () => {
    h = await harness();
    const record = await h.captured();
    const vm = await h.service.vm();
    const machine = await vm.fork(record.pointId!, "left");
    h.service.store.update(record.id, (s) => {
      s.internal.doomed.push(machine);
      s.internal.owner = { pid: DEAD };
    });
    await h.service.resume();
    expect(h.machines()).toEqual([]);
    expect(h.points()).toEqual([record.pointId]);
    expect(h.service.show(record.id)).toMatchObject({ status: "captured", pointId: record.pointId });
    expect(stored(record.id).internal.doomed).toEqual([]);
  });

  it("gives a captured one its control runs when they died with the process", async () => {
    h = await harness();
    const record = await h.captured();
    const vm = await h.service.vm();
    const { machineId } = await h.service.fork(record.id, "agent", "claude");
    const seeded = await vm.capture(machineId, "seeded again");
    await h.service.remove(machineId);
    h.service.store.update(record.id, (s) => {
      delete s.record.needs;
      s.internal.seededPointId = seeded;
      s.internal.owner = { pid: DEAD };
    });
    await h.service.resume();
    await h.service.drain();
    expect(h.service.show(record.id).needs?.controls.map((c) => c.name)).toEqual(["no-history"]);
    expect([h.machines(), h.points()]).toEqual([[], [record.pointId]]);
    expect(stored(record.id).internal.owner).toBeUndefined();
  });

  it("leaves a live owner alone until it is silent for 30 minutes", async () => {
    h = await harness();
    const { id, machine } = await left("booting", "sourceMachineId", process.ppid);
    await h.service.resume();
    expect(h.service.show(id).status).toBe("booting");
    expect(h.machines()).toEqual([machine]);
    expect(takenBy(bundle("joins"))).toBe(id);
    shift(id, 31 * MINUTE);
    await h.service.resume();
    expect(h.service.show(id).status).toBe("failed");
    expect(h.machines()).toEqual([]);
  });

  it("does not take over what this process is working on", async () => {
    h = await harness(gated());
    await h.ingest();
    await h.service.resume();
    expect(h.service.show(fixture().id).status).toMatch(/building|booting/);
    release();
    await h.service.drain();
    expect(h.service.show(fixture().id).status).toBe("captured");
  });
});

describe("Bugfork CLI", () => {
  it("says which capsule took a repeat, and runs it anyway with --replace", async () => {
    const dir = mkdtempSync(join(tmpdir(), "capsule-burst-"));
    const file = join(dir, "repeat.json");
    writeFileSync(file, JSON.stringify(bundle("repeat")));
    const run = (...args: string[]) =>
      new Promise<{ code: number; out: string }>((resolve) =>
        execFile(process.execPath, ["bin/bugfork.js", ...args, "--fake"], { cwd: root, env: { PATH: process.env.PATH!, BUGFORK_DATA_DIR: dir, BUGFORK_INGEST_SECRET: SECRET } }, (error, stdout, stderr) =>
          resolve({ code: error ? Number(error.code) : 0, out: stdout + stderr })),
      );
    try {
      expect((await run("reproduce", "fixtures/ledgerly-bundle.json")).code).toBe(0);
      const joined = await run("reproduce", file);
      expect(joined.out).toContain(`${fixture().id} took this failure (status captured, 2 so far); use --replace`);
      expect(joined.code).toBe(1);
      const forced = await run("reproduce", file, "--replace");
      expect(forced.out).toContain("SAME ERROR REPRODUCED");
      expect(forced.code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
