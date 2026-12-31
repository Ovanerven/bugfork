import { connect, GiB } from "virtax";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectNoEgress, fixture, harness, type Harness, type Options } from "./harness.ts";

let h: Harness;
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const direct = () => connect({ endpoint: "127.0.0.1", apiKey: "fake" });
/** The networks named by every Machine.Create, in order. */
const netsAsked = () => h.creates().flatMap((c) => c.devices.filter((d: any) => d.net).map((d: any) => d.net.network as string));

/** The next call of this kind, such as "Network.Remove", fails before it reaches the cluster. */
async function refuseOnce(call: string) {
  const client = await direct();
  const wire = Object.getPrototypeOf((client.network as any).wire);
  await client.close();
  const real = wire.unary;
  let refused = false;
  vi.spyOn(wire, "unary").mockImplementation(function (this: unknown, ...args: unknown[]) {
    if (!refused && `${args[0]}.${args[1]}` === call) {
      refused = true;
      return Promise.reject(new Error(`${call} refused`));
    }
    return real.apply(this, args);
  });
}

async function neverRunsOnce() {
  const client = await direct();
  vi.spyOn(Object.getPrototypeOf(client.machine), "until").mockRejectedValueOnce(new Error("never ran"));
  await client.close();
}

async function capturedCapsule(options?: Options) {
  h = await harness(options);
  return h.captured();
}

describe("one network per machine", () => {
  it("puts the source, every fork and a reset fork on networks of their own, egress off", async () => {
    const record = await capturedCapsule({ env: { BUGFORK_SOURCE_AFTER_CAPTURE: "keep" } });
    const one = await h.service.fork(record.id, "agent", "claude");
    await h.service.fork(record.id, "agent", "codex");
    const reset = await h.service.reset(one.machineId);
    await h.service.drain();

    // Source, control run without the earlier requests, two forks and the reset fork.
    expect(netsAsked()).toHaveLength(5);
    expect(new Set(netsAsked()).size).toBe(5);
    expectNoEgress(h, 5);
    // The source, the second fork and the reset fork are left, each the only one its network is labelled for.
    expect(h.networks().map((n) => n.labels["bugfork-machine"]).sort()).toEqual(h.machines().sort());
    expect(h.machines()).toContain(reset.machineId);
    expect(h.networks().every((n) => n.name.startsWith(`bugfork-${record.id}`))).toBe(true);
  });

  it("leaves no network after capture, fork removal and reset", async () => {
    const record = await capturedCapsule();
    expect(h.networks()).toEqual([]);
    const { machineId } = await h.service.fork(record.id, "agent", "claude");
    const reset = await h.service.reset(machineId);
    await h.service.drain();
    expect(h.networks()).toHaveLength(1);
    await h.service.remove(reset.machineId);
    expect(h.networks()).toEqual([]);
  });

  it.each([
    ["purge", () => h.service.purge(fixture().subjects[0]!)],
    ["expiry", () => h.service.sweep(Date.now() + 8 * 86_400_000)],
  ])("leaves no network after %s", async (_name, end) => {
    const record = await capturedCapsule({ env: { BUGFORK_SOURCE_AFTER_CAPTURE: "stop" } });
    await h.service.fork(record.id, "agent", "claude");
    expect(h.networks()).toHaveLength(2);
    expect((await end()).failed).toEqual([]);
    expect(h.networks()).toEqual([]);
    expect(h.machines()).toEqual([]);
  });

  it("keeps the name within 128 characters", async () => {
    h = await harness();
    const vm = await h.service.vm();
    const image = await vm.image("registry.invalid/app:1");
    await vm.create({ name: "a".repeat(128), image, cpus: 1, memoryMiB: 1024, env: {}, labels: {} });
    expect(h.networks()[0]!.name).toBe(`bugfork-${"a".repeat(120)}`);
  });
});

describe("a machine that cannot be made", () => {
  const failures: [string, () => Promise<void>][] = [
    ["the machine is refused", () => refuseOnce("Machine.Create")],
    ["labelling its network fails", () => refuseOnce("Network.Update")],
    ["it never runs", neverRunsOnce],
  ];

  it.each(failures)("leaves no machine, disk or network of the source when %s", async (_name, fail) => {
    h = await harness();
    await fail();
    await h.ingest();
    await h.service.drain();
    expect(h.service.show(fixture().id).status).toBe("failed");
    expect(h.machines()).toEqual([]);
    expect(h.networks()).toEqual([]);
    expect(h.disks()).toBe(0);
  });

  it.each(failures)("leaves no machine, disk or network of a fork when %s", async (_name, fail) => {
    const record = await capturedCapsule();
    const disks = h.disks();
    await fail();
    await expect(h.service.fork(record.id, "agent", "claude")).rejects.toThrow(/refused|never ran/);
    expect(h.machines()).toEqual([]);
    expect(h.networks()).toEqual([]);
    expect(h.disks()).toBe(disks);
  });

  it("answers the first error when a cleanup fails too, and runs the other cleanups", async () => {
    const record = await capturedCapsule();
    const disks = h.disks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await neverRunsOnce();
    await refuseOnce("Machine.Remove");
    await expect(h.service.fork(record.id, "agent", "claude")).rejects.toThrow("never ran");
    // The refused removal leaves the machine, which still holds its disk and network: each was tried.
    expect(h.machines()).toHaveLength(1);
    expect(h.disks()).toBe(disks + 1);
    expect(h.control.server.calls.filter((c) => c.method === "Disk.Remove").length).toBeGreaterThan(0);
    expect(h.control.server.calls.filter((c) => c.method === "Network.Remove").length).toBeGreaterThan(0);
  });
});

describe("networks Bugfork did not make for a machine", () => {
  it("survive, also the old shared one when what was on it is forked and removed", async () => {
    h = await harness();
    const client = await direct();
    const foreign = await client.network.create({ name: "theirs" });
    const shared = await client.network.create({ name: "capsule" });
    const old = await client.machine.create({
      name: "old",
      cpus: 1,
      memory: GiB(1),
      from: await client.image.oci("registry.invalid/app:1"),
      devices: [client.machine.device.net({ name: "main", network: shared.id, egress: false })],
    });
    const vm = await h.service.vm();
    const fork = await vm.fork(await vm.capture(old.id, "old"), "old-fork");
    expect(netsAsked().at(-1)).not.toBe(shared.id);
    await vm.remove(fork);
    await vm.remove(old.id);
    expect(h.machines()).toEqual([]);
    expect(h.networks().map((n) => n.id).sort()).toEqual([foreign.id, shared.id].sort());
    await client.close();
  });
});

describe("a network whose process died before its machine was made", () => {
  it("is removed once it is old enough, unless a machine is on it", async () => {
    h = await harness();
    const client = await direct();
    const labels = { "bugfork-machine": "none-yet" };
    await client.network.create({ name: "stray", labels });
    const used = await client.network.create({ name: "used", labels });
    const foreign = await client.network.create({ name: "theirs" });
    await client.machine.create({
      name: "on-it",
      from: await client.image.oci("registry.invalid/app:1"),
      devices: [client.machine.device.net({ name: "main", network: used.id, egress: false })],
    });
    const vm = await h.service.vm();
    await h.service.resume();
    expect(h.networks()).toHaveLength(3); // One may be in the middle of being made.
    await vm.removeStrayNetworks(Date.now() + 31 * 60_000);
    expect(h.networks().map((n) => n.id).sort()).toEqual([used.id, foreign.id].sort());
    await client.close();
  });
});

describe("an imported disk that no machine took", () => {
  it("is removed once it is old enough, and nothing else is", async () => {
    const record = await capturedCapsule();
    await h.service.drain();
    const vm = await h.service.vm();
    await vm.image("registry.invalid/app:1"); // As if the process died here.
    const [disks, kept] = [h.disks(), h.kept()];
    expect(kept).toBe(1);
    await h.service.resume();
    expect(h.disks()).toBe(disks);
    await vm.removeStrayImages(Date.now() + 31 * 60_000);
    expect([h.disks(), h.kept()]).toEqual([disks - 1, kept]);
    await h.service.fork(record.id, "agent", "claude"); // The point still has its disk.
  });
});

describe("a network that cannot be removed", () => {
  it("is kept as a failure by purge and removed by the next one", async () => {
    const record = await capturedCapsule();
    const { machineId } = await h.service.fork(record.id, "agent", "claude");
    await refuseOnce("Network.Remove");
    const subject = fixture().subjects[0]!;
    const first = await h.service.purge(subject);
    expect(first.failed).toEqual([{ id: record.id, error: `${machineId}: Network.Remove refused` }]);
    expect(h.machines()).toEqual([]);
    expect(h.networks()).toHaveLength(1);
    expect(h.service.show(record.id).forks.map((f) => f.machineId)).toEqual([machineId]);
    expect(await h.service.purge(subject)).toEqual({ purged: [record.id], failed: [] });
    expect(h.networks()).toEqual([]);
  });
});
