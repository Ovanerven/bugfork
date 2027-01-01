import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { GuestRequest, GuestResponse } from "../src/guest.ts";
import { verdict } from "../src/controls.ts";
import type { Vm } from "../src/vm.ts";
import { expectNoEgress, fixture, harness, signed, type Harness } from "./harness.ts";

let h: Harness;
const releases: (() => void)[] = [];
afterEach(async () => {
  releases.splice(0).forEach((release) => release());
  await h.close();
});

const DEV = "registry.invalid/ledgerly-dev";
const DAY = 86_400_000;
const bug = { status: 500, headers: { "x-capsule-fingerprint": fixture().error.fingerprint } };
const ok = { status: 200, body: "{}" };

type Kind = "source" | "dev" | "no-history";
interface Machine {
  kind: Kind;
  /** The roles of the requests this machine's app got, also those of the machine it was forked from. */
  got: GuestRequest["role"][];
}

interface World {
  env?: Record<string, string>;
  /** What the trigger answers on each kind of machine; the bug where nothing is given. */
  answers?: Partial<Record<Kind, Partial<GuestResponse>>>;
  wrap?: (vm: Vm) => Vm;
}

/** A fake app with state of its own on every machine, copied into a point and from it into a fork, as memory is. */
async function world({ env, answers = {}, wrap }: World = {}) {
  const machines = new Map<string, Machine>();
  const points = new Map<string, Machine>();
  const of = (id: string) => machines.get(id)!;
  const copy = (m: Machine, kind = m.kind): Machine => ({ kind, got: [...m.got] });
  h = await harness({
    ...(env ? { env } : {}),
    app: {
      request(request, id) {
        const machine = of(id);
        machine.got.push(request.role);
        return request.role === "trigger" ? (answers[machine.kind] ?? bug) : undefined;
      },
    },
    wrap: (vm) => {
      const { create, fork, capture } = vm;
      vm.create = async (options) => {
        const id = await create.call(vm, options);
        machines.set(id, { kind: options.labels.role === "control" ? "dev" : "source", got: [] });
        return id;
      };
      vm.capture = async (id, name) => {
        const point = await capture.call(vm, id, name);
        points.set(point, copy(of(id)));
        return point;
      };
      vm.fork = async (point, name, labels) => {
        const id = await fork.call(vm, point, name, labels);
        machines.set(id, copy(points.get(point)!, labels?.role === "control" ? "no-history" : "source"));
        return id;
      };
      return wrap?.(vm) ?? vm;
    },
  });
  const ran = (kind: Kind) => [...machines.values()].filter((m) => m.kind === kind);
  return { ran };
}

const withDev = { BUGFORK_DEV_IMAGE: DEV };
const controlSteps = (id = fixture().id) => h.service.show(id).timeline.filter((s) => s.step === "control");
const needs = () => h.service.show(fixture().id).needs;

/** Only the capsule's point is left, with its one disk. */
function expectClean() {
  const record = h.service.show(fixture().id);
  expect(h.points()).toEqual(record.pointId ? [record.pointId] : []);
  expect(h.machines()).toEqual([]);
  expect(h.networks()).toEqual([]);
  expect(h.disks()).toBe(record.pointId ? 1 : 0);
  const stored = h.service.require(record.id).internal;
  expect(stored.doomed).toEqual([]);
  expect(stored.seededPointId).toBeUndefined();
}

/** The developer's machine cannot be made. */
const failDev = (vm: Vm) => {
  const real = vm.create;
  return (o: Parameters<Vm["create"]>[0]) => (o.labels.role === "control" ? Promise.reject(new Error("no room")) : real.call(vm, o));
};

describe("control runs", () => {
  it("says environment when the developer's environment works, booted with its image and size and given the trail", async () => {
    const { ran } = await world({ env: { ...withDev, BUGFORK_DEV_CPUS: "8", BUGFORK_DEV_MEMORY_MIB: "3000" }, answers: { dev: ok } });
    await h.captured();

    expect(needs()).toMatchObject({
      verdict: "environment",
      controls: [{ name: "dev-environment", reproduced: false, status: 200 }, { name: "no-history", reproduced: true, status: 500 }],
    });
    expect(ran("dev")[0]!.got).toEqual(["health", "seed", "trail", "trail", "trigger"]);
    const dev = h.creates().find((c) => c.described.labels.labels.role === "control" && c.start.oci)!;
    expect(h.creates().map((c) => c.described.labels.labels.role)).toEqual(["source", "control", "control", "control"]);
    expect(h.control.server.calls.filter((c) => c.method === "Disk.FromImage").map((c) => (c.request as any).image)).toContain(`${DEV}:a1b2c3d`);
    expect(Number(dev.start.oci.size.cpus)).toBe(8);
    expect(Number(dev.start.oci.size.memory)).toBe(3000 * 2 ** 20);
    const tokens = h.creates().filter((c) => c.start.oci).map((c) => c.start.oci.inside.environment.env.CAPSULE_TOKEN.value);
    expect(new Set(tokens).size).toBe(2);
    expectNoEgress(h, 3);
    expect(controlSteps().map((s) => s.ok)).toEqual([true, true, true, true]);
    expect(controlSteps().map((s) => s.detail)).toContain(`dev-environment: HTTP 200, not reproduced on ${DEV}:a1b2c3d, 8 CPUs, 3000 MiB`);
    expectClean();
  });

  it("says history when only the run without the earlier requests works, and gives that run no trail", async () => {
    const { ran } = await world({ env: withDev, answers: { "no-history": ok } });
    await h.captured();
    expect(needs()).toMatchObject({ verdict: "history", controls: [{ reproduced: true }, { name: "no-history", reproduced: false, status: 200 }] });
    // What the seeded machine had, then the trigger and nothing else.
    expect(ran("no-history")[0]!.got).toEqual(["health", "seed", "trigger"]);
    expectClean();
  });

  it("says environment when both work, and keeps both results", async () => {
    await world({ env: withDev, answers: { dev: ok, "no-history": ok } });
    await h.captured();
    expect(needs()).toMatchObject({ verdict: "environment", controls: [{ reproduced: false }, { reproduced: false }] });
  });

  it("says not isolated when both controls give the same error", async () => {
    await world({ env: withDev });
    await h.captured();
    expect(needs()).toMatchObject({ verdict: "not-isolated", controls: [{ reproduced: true }, { reproduced: true }] });
    expectClean();
  });

  it("takes another server error as no evidence, and says so", async () => {
    await world({ env: withDev, answers: { dev: { status: 503 }, "no-history": { status: 502 } } });
    await h.captured();
    expect(needs()).toMatchObject({ verdict: "not-isolated", controls: [{ status: 503, reproduced: false }, { status: 502 }] });
    expect(needs()!.controls[0]!.detail).toContain("the request did not work either: not evidence");
  });

  it("counts only a request that worked: a 404 may mean the app never got as far", () => {
    const control = { name: "no-history" as const, reproduced: false, ms: 1 };
    expect(verdict([{ ...control, status: 404 }])).toBe("not-isolated");
    expect(verdict([{ ...control, name: "dev-environment", status: 404 }])).toBe("not-isolated");
    expect(verdict([{ ...control, status: 302 }])).toBe("history");
    expect(verdict([{ ...control, status: 500 }])).toBe("not-isolated");
  });

  it("records a failed step and no result when the developer's machine does not boot", async () => {
    await world({
      env: withDev,
      answers: { "no-history": ok },
      wrap: (vm) => Object.assign(vm, { create: failDev(vm) }),
    });
    await h.captured();
    expect(needs()).toMatchObject({ verdict: "history", controls: [{ name: "no-history" }] });
    expect(needs()!.controls).toHaveLength(1);
    expect(controlSteps().find((s) => !s.ok)!.detail).toBe("dev-environment: no room");
    expectClean();
  });

  it("claims nothing when no control finished", async () => {
    await world({ env: withDev, wrap: (vm) => Object.assign(vm, { fork: () => Promise.reject(new Error("no room")), create: failDev(vm) }) });
    await h.captured();
    expect(needs()).toBeUndefined();
    expectClean();
  });

  it("goes on without the no-history control when the seeded capture fails", async () => {
    let first = true;
    const { ran } = await world({
      env: withDev,
      wrap: (vm) => {
        const real = vm.capture;
        vm.capture = (id, name) => (first ? ((first = false), Promise.reject(new Error("busy"))) : real.call(vm, id, name));
        return vm;
      },
    });
    await h.captured();
    expect(controlSteps()[0]).toMatchObject({ ok: false, detail: "busy" });
    expect(needs()!.controls.map((c) => c.name)).toEqual(["dev-environment"]);
    expect(ran("no-history")).toEqual([]);
    expectClean();
  });

  it("takes no seeded point without a trail, and runs nothing without a developer image either", async () => {
    await world();
    await h.captured(signed((b) => (b.trail = [])));
    expect(controlSteps()).toEqual([]);
    expect(needs()).toBeUndefined();
    expect(h.control.server.calls.filter((c) => c.method === "Machine.Capture")).toHaveLength(1);
    expect(h.creates()).toHaveLength(1);
    expectClean();
  });

  it("skips the developer run when its image and size are the matched ones", async () => {
    const { ran } = await world({ env: { BUGFORK_DEV_IMAGE: "registry.invalid/ledgerly" } });
    await h.captured();
    expect(ran("dev")).toEqual([]);
    expect(needs()!.controls.map((c) => c.name)).toEqual(["no-history"]);
  });

  it("removes the seeded point when the error does not come back", async () => {
    await world({ env: withDev, answers: { source: ok } });
    await h.ingest();
    await h.service.drain();
    expect(h.service.show(fixture().id).status).toBe("not-reproduced");
    expect(needs()).toBeUndefined();
    expect(h.creates()).toHaveLength(1);
    expectClean();
  });

  it("removes the seeded point when the pipeline fails after it", async () => {
    await world({
      wrap: (vm) => {
        const real = vm.capture;
        let captures = 0;
        vm.capture = (id, name) => (++captures === 2 ? Promise.reject(new Error("disk full")) : real.call(vm, id, name));
        return vm;
      },
    });
    await h.ingest();
    await h.service.drain();
    expect(h.service.show(fixture().id).status).toBe("failed");
    expectClean();
  });
});

/** Holds the first call of `method` that `when` picks until released, so that something can happen meanwhile. */
function gate<M extends "create" | "fork" | "capture" | "exec">(method: M, when: (args: Parameters<Vm[M]>) => boolean, after = false) {
  let arrive!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  releases.push(release);
  let used = false;
  const wrap = (vm: Vm) => {
    const real = (vm[method] as (...args: unknown[]) => Promise<unknown>).bind(vm);
    (vm as any)[method] = async (...args: unknown[]) => {
      if (used || !when(args as Parameters<Vm[M]>)) return real(...args);
      used = true;
      // `after`: the cluster has made it, the service does not know yet.
      const made = after ? await real(...args) : undefined;
      arrive();
      await held;
      return after ? made : real(...args);
    };
    return vm;
  };
  return { wrap, reached, release };
}

/** The trigger sent by the walk of the developer's run, which is the only one that sends a trail to a second machine. */
function walkGate() {
  let source: string | undefined;
  return gate("exec", ([machine, , options]) => {
    const request = options?.input ? (JSON.parse(options.input) as GuestRequest) : undefined;
    source ??= machine;
    return request?.role === "trail" && machine !== source;
  });
}

describe("controls and the capsule", () => {
  it("leaves the capsule captured and forkable while a control hangs, one capsule at a time", async () => {
    const hang = walkGate();
    await world({ env: withDev, wrap: hang.wrap });
    await h.ingest();
    await hang.reached;
    const record = h.service.show(fixture().id);
    expect(record.status).toBe("captured");
    const { machineId } = await h.service.fork(record.id, "agent", "claude");
    await h.service.remove(machineId);

    const second = signed((b) => {
      b.id = "cap_01JGOTHER000000000000000AA";
      b.subjects = ["someone-else"];
      b.app.commit = "e4f5a6b"; // Another bug: the same one would only be counted.
    });
    // Its control runs are under way, so nobody may take the first one over.
    expect(h.service.store.get(record.id)!.internal.owner).toEqual({ pid: process.pid });
    await h.service.resume();
    await h.ingest(second);
    while (h.service.show(second.id).status !== "captured") await new Promise((later) => setTimeout(later, 10));
    expect(controlSteps(second.id)).toHaveLength(1); // Its seeded point only: its controls wait.
    // A purge of a capsule that waits does not wait for the one that runs.
    expect((await h.service.purge(second.subjects[0]!)).failed).toEqual([]);
    expect(existsSync(join(h.dir, "capsules", `${second.id}.json`))).toBe(false);
  });

  const moments: [string, () => ReturnType<typeof gate>][] = [
    ["the seeded capture", () => gate("capture", ([, name]) => name.endsWith("-seeded"), true)],
    ["the developer's boot", () => gate("create", ([o]) => o.labels.role === "control", true)],
    ["the no-history fork", () => gate("fork", () => true, true)],
    ["the walk", walkGate],
  ];
  const ends: [string, (subject: string) => Promise<{ failed: unknown[] }>, boolean][] = [
    ["purge", (subject) => h.service.purge(subject), true],
    ["expiry", () => h.service.sweep(Date.now() + 8 * DAY), false],
  ];

  describe.each(ends)("%s", (_end, end, erased) => {
    it.each(moments)("during %s leaves nothing", async (_moment, at) => {
      const moment = at();
      await world({ env: withDev, wrap: moment.wrap });
      await h.ingest();
      await moment.reached;
      const ending = end(fixture().subjects[0]!);
      // It has to wait for what it cannot see yet.
      await new Promise((later) => setTimeout(later, 20));
      moment.release();
      expect((await ending).failed).toEqual([]);
      await h.service.drain();
      expect([h.machines(), h.points(), h.disks(), h.networks()]).toEqual([[], [], 0, []]);
      expect(existsSync(join(h.dir, "capsules", `${fixture().id}.json`))).toBe(!erased);
      if (!erased) {
        expect(h.service.require(fixture().id).internal).toEqual({ doomed: [] });
        expect(needs()).toBeUndefined();
      }
    });
  });

  it("cleans up when another process purges during a control", async () => {
    const hang = walkGate();
    await world({ env: withDev, wrap: hang.wrap });
    await h.ingest();
    await hang.reached;
    // As the CLI would: a service of its own on the same data, which knows of no running control.
    const other = new (h.service.constructor as typeof import("../src/service.ts").BugforkService)(h.config, () => h.service.vm());
    expect((await other.purge(fixture().subjects[0]!)).failed).toEqual([]);
    hang.release();
    await h.service.drain();
    expect([h.machines(), h.points(), h.disks(), h.networks()]).toEqual([[], [], 0, []]);
    expect(existsSync(join(h.dir, "capsules", `${fixture().id}.json`))).toBe(false);
  });

  let forks = 0;
  const made: [string, () => ReturnType<typeof gate>][] = [
    ["the point of the developer's machine", () => gate("capture", ([, name]) => name.endsWith("-developer"), true)],
    ["the fork that is asked again", () => ((forks = 0), gate("fork", () => ++forks === 2, true))],
  ];
  it.each(made)("removes %s when another process purged while it was made", async (_what, at) => {
    const moment = at();
    await world({ env: withDev, answers: { dev: ok }, wrap: moment.wrap });
    await h.ingest();
    await moment.reached;
    const other = new (h.service.constructor as typeof import("../src/service.ts").BugforkService)(h.config, () => h.service.vm());
    expect((await other.purge(fixture().subjects[0]!)).failed).toEqual([]);
    moment.release();
    await h.service.drain();
    expect([h.machines(), h.points(), h.disks(), h.networks()]).toEqual([[], [], 0, []]);
  });

  it("drops the details on expiry and keeps the verdict", async () => {
    await world({ env: withDev, answers: { dev: ok } });
    await h.captured();
    await h.service.sweep(Date.now() + 8 * DAY);
    expect(needs()).toEqual({
      verdict: "environment",
      controls: [
        { name: "dev-environment", reproduced: false, status: 200, ms: expect.any(Number) },
        { name: "no-history", reproduced: true, status: 500, ms: expect.any(Number) },
      ],
    });
    expect(JSON.stringify(h.service.show(fixture().id))).not.toContain(DEV);
  });
});
