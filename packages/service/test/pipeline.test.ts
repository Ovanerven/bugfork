import { connect } from "virtax";
import { afterEach, describe, expect, it } from "vitest";
import { expectNoEgress, fixture, harness, SECRET, signed, TOKEN, type Harness } from "./harness.ts";

let h: Harness;
afterEach(async () => h.close());

describe("ingest", () => {
  it("rejects a bad signature, a tampered bundle and a missing header, and stores nothing", async () => {
    h = await harness();
    expect((await h.ingest(fixture(), "bm9wZQ==")).status).toBe(401);
    const tampered = fixture();
    tampered.state.tables.tenants![0]!.currency = "EUR";
    expect((await h.ingest(tampered)).status).toBe(401);
    expect((await h.api("POST", "/api/ingest", fixture())).status).toBe(401);
    expect(h.service.list()).toEqual([]);
    expect(h.creates()).toEqual([]);
  });

  it("rejects a signed bundle whose id is not a capsule id", async () => {
    h = await harness();
    expect((await h.ingest(signed((b) => (b.id = "../../etc/x")))).status).toBe(400);
  });

  it("answers a repeated bundle without running it again", async () => {
    h = await harness();
    await h.captured();
    const again = await h.ingest();
    expect(again.status).toBe(200);
    expect(again.body.status).toBe("captured");
    // The source and the control run without the earlier requests: the repeat made nothing.
    expect(h.creates()).toHaveLength(2);
  });
});

describe("reproduce", () => {
  it("seeds, replays in order, verifies and captures a point", async () => {
    h = await harness();
    const record = await h.captured();
    expect(record.timeline.map((s) => s.step)).toEqual(["ingest", "image", "boot", "seed", "control", "replay", "verify", "capture", "control"]);
    expect(record.timeline.every((s) => s.ok && s.ms >= 0 && Number.isInteger(s.ms))).toBe(true);
    expect(record.reproducedFingerprint).toBe(fixture().error.fingerprint);
    expect(h.points()).toEqual([record.pointId]);
    expect(Date.parse(record.expiresAt) - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    // The source machine and its disk are gone; the point's frozen disk stays.
    expect(h.machines()).toEqual([]);
    expect(h.disks()).toBe(1);

    expect(h.seen.map((s) => s.request.role)).toEqual(["health", "seed", "trail", "trail", "trigger", "trigger"]);
    // The last one is the control run without the earlier requests, on another machine.
    expect(h.seen[5]!.machine).not.toBe(h.seen[0]!.machine);
    expect(h.seen.slice(0, 5).map((s) => new URL(s.request.url).pathname)).toEqual([
      "/__capsule/health", "/__capsule/seed", "/api/invoice/preview", "/api/subscription/plan", "/api/invoice/preview",
    ]);
    expect(h.seen[3]!.request).toMatchObject({ method: "POST", body: '{"plan":"starter"}' });
    expect(JSON.parse(h.seen[1]!.request.body!)).toEqual(fixture().state);

    const [create] = h.creates();
    const env = Object.fromEntries(Object.entries(create.start.oci.inside.environment.env).map(([k, v]: any) => [k, v.value]));
    expect(env.CAPSULE_MODE).toBe("replay");
    expect(env.CAPSULE_CLOCK).toBe(fixture().createdAt);
    const token = env.CAPSULE_TOKEN as string;
    expect(token).toHaveLength(48);
    expect([SECRET, TOKEN]).not.toContain(token);
    expect(h.seen[1]!.request.headers["x-capsule-token"]).toBe(token);
    // The ingest secret never goes near a machine.
    expect(JSON.stringify([h.creates(), h.seen])).not.toContain(SECRET);
  });

  it("creates every machine, source, fork and reset, with egress off on all nets", async () => {
    h = await harness();
    const record = await h.captured();
    const { machineId } = await h.service.fork(record.id, "agent", "claude");
    await h.service.reset(machineId);
    await h.service.drain();
    expectNoEgress(h, 3);
    const client = await connect({ endpoint: "127.0.0.1", apiKey: "fake" });
    for (const machine of await client.machine.list()) {
      for (const device of machine.devices) if (device.kind === "net") expect(device.egress).toBe(false);
    }
    await client.close();
  });

  it("keeps or stops the source machine when configured", async () => {
    h = await harness({ env: { BUGFORK_SOURCE_AFTER_CAPTURE: "stop" } });
    await h.captured();
    expect(h.machines()).toHaveLength(1);
    expect(h.control.state.machines.get(h.machines()[0]).phase).toBe("PHASE_STOPPED");
  });

  it("marks another error as not reproduced and takes no point", async () => {
    h = await harness({ app: { request: (r) => (r.role === "trigger" ? { status: 500, headers: { "x-capsule-fingerprint": "other" } } : undefined) } });
    await h.ingest();
    await h.service.drain();
    const record = h.service.show(fixture().id);
    expect(record.status).toBe("not-reproduced");
    expect(record.pointId).toBeUndefined();
    expect(record.reproducedFingerprint).toBe("other");
    expect(h.machines()).toEqual([]);
    expect(h.disks()).toBe(0);
    expect((await h.api("POST", `/api/capsules/${record.id}/forks`, { purpose: "agent", by: "x" })).status).toBe(409);
  });

  it("says which parts of the request redaction left out when the error stays away", async () => {
    h = await harness({ app: { request: (r) => (r.role === "trigger" ? { status: 200 } : undefined) } });
    const bundle = signed((b) => {
      b.redaction.dropped = ["trigger.headers.cookie", "trigger.query.where[roles][contains]", "state.tables.users[].email"];
    });
    expect((await h.ingest(bundle)).status).toBe(202);
    await h.service.drain();
    const step = h.service.show(bundle.id).timeline.findLast((s) => s.step === "verify");
    expect(step?.detail).toContain("Redaction left out 1 field of the requests, which can be why: trigger.query.where[roles][contains]");
  });

  it("records the failing step and removes the machine", async () => {
    h = await harness({ app: { request: (r) => (r.role === "seed" ? { status: 403, body: "bad token" } : undefined) } });
    await h.ingest();
    await h.service.drain();
    const record = h.service.show(fixture().id);
    expect(record.status).toBe("failed");
    expect(record.timeline.at(-1)).toMatchObject({ step: "seed", ok: false, detail: "seed answered 403" });
    expect(h.machines()).toEqual([]);
  });

  it("retries the health check when the machine does not take commands yet", async () => {
    let failures = 2;
    h = await harness({
      wrap: (vm) => {
        const real = vm.exec.bind(vm);
        vm.exec = async (...args) => (failures-- > 0 ? Promise.reject(new Error("not ready")) : real(...args));
        return vm;
      },
    });
    await h.captured();
  });

  it("uses a configured image reference as it is when it has a tag", async () => {
    h = await harness({ env: { BUGFORK_APP_IMAGE: "10.0.0.2:5000/ledgerly:demo" } });
    expect((await h.captured()).timeline[1]!.detail).toBe("10.0.0.2:5000/ledgerly:demo for BUGFORK_APP_IMAGE");
  });

  it("tags an untagged image with the bundle's commit", async () => {
    h = await harness({ env: { BUGFORK_APP_IMAGE: "10.0.0.2:5000/ledgerly" } });
    expect((await h.captured()).timeline[1]!.detail).toBe("10.0.0.2:5000/ledgerly:a1b2c3d for BUGFORK_APP_IMAGE");
  });
});
