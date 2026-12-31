import type { BundleV1 } from "@bugfork/contract";
import { afterEach, describe, expect, it } from "vitest";
import { invalidBundle } from "../src/bundle.ts";
import { loadConfig } from "../src/config.ts";
import { matchEnvironment, tagged } from "../src/match.ts";
import { fixture, harness, signed, umami, type Harness } from "./harness.ts";

const TRIXIE = "postgres:17.12-trixie";
const BOOKWORM = "postgres:17.12-bookworm";
const IMAGES = { [TRIXIE]: "10.0.0.2:5000/umami-trixie", [BOOKWORM]: "10.0.0.2:5000/umami-bookworm:v1" };
const MAP = { BUGFORK_REPLAY_IMAGES: JSON.stringify(IMAGES) };

type Environment = NonNullable<BundleV1["environment"]>;
const bundle = (environment?: Environment): BundleV1 => ({ ...fixture(), ...(environment ? { environment } : {}) });
const services = (...images: (string | undefined)[]): Environment => ({
  services: images.map((image, i) => ({ name: `service${i}`, ...(image ? { image } : {}) })),
});
const match = (environment?: Environment, env: Record<string, string> = {}) =>
  matchEnvironment(bundle(environment), loadConfig({ ...MAP, ...env }));
const sized = (machine: Environment["machine"], env?: Record<string, string>) => match({ ...services(TRIXIE), machine }, env);

describe("image", () => {
  it("chooses by the recorded service image and tags an untagged reference", () => {
    expect(match(services(TRIXIE))).toMatchObject({ image: "10.0.0.2:5000/umami-trixie:a1b2c3d", services: [TRIXIE] });
    expect(match(services(BOOKWORM))).toMatchObject({ image: "10.0.0.2:5000/umami-bookworm:v1", services: [BOOKWORM] });
  });

  it("tags only references without a tag or digest", () => {
    expect(tagged("10.0.0.2:5000/app", "abc")).toBe("10.0.0.2:5000/app:abc");
    expect(tagged("app:1", "abc")).toBe("app:1");
    expect(tagged("app@sha256:00", "abc")).toBe("app@sha256:00");
  });

  it("refuses an unmapped service image, also when a fallback is set", () => {
    for (const image of ["postgres:16", "constructor", "__proto__", `${TRIXIE} `]) {
      expect(() => match(services(TRIXIE, image), { BUGFORK_APP_IMAGE: "app" })).toThrow(`service image ${image}. Add it to BUGFORK_REPLAY_IMAGES`);
    }
  });

  it("refuses images that lead to different replay images", () => {
    expect(() => match(services(TRIXIE, BOOKWORM))).toThrow(`${TRIXIE} -> ${IMAGES[TRIXIE]}, ${BOOKWORM} -> ${IMAGES[BOOKWORM]}`);
    expect(() => match({ ...services(TRIXIE), app: { image: BOOKWORM } })).toThrow("gives different ones");
  });

  it("lets a mapped app image choose, and notes an unmapped one", () => {
    expect(match({ services: [], app: { image: BOOKWORM } })).toMatchObject({ image: IMAGES[BOOKWORM], services: [] });
    expect(match({ ...services(TRIXIE), app: { image: "node:22" } }).notes?.join()).toContain("app image node:22 is not in");
  });

  it("falls back to BUGFORK_APP_IMAGE only when nothing recorded chooses, and says so", () => {
    for (const environment of [undefined, services(undefined), { services: [], app: { image: "constructor" } }]) {
      const made = match(environment, { BUGFORK_APP_IMAGE: "app" });
      expect(made.image).toBe("app:a1b2c3d");
      expect(made.notes?.join()).toContain("operator's choice, not a match");
    }
    expect(match(services(undefined), { BUGFORK_APP_IMAGE: "app" }).notes).toContain("Service service0 was recorded without an image.");
    expect(() => match()).toThrow("BUGFORK_APP_IMAGE is not set, and the bundle records no service image and no app image");
    expect(() => match({ services: [], app: { image: "node:22" } })).toThrow("its app image node:22 is not in");
  });
});

describe("size", () => {
  it("boots the recorded size and says the services share the memory", () => {
    expect(sized({ cpus: 3, memoryMiB: 1024 })).toMatchObject({ cpus: 3, memoryMiB: 1024, notes: ["The app and its services share this VM's memory."] });
  });

  it("rounds a fraction of a CPU up and holds CPUs to the limit", () => {
    expect(sized({ cpus: 0.5 })).toMatchObject({ cpus: 1 });
    expect(sized({ cpus: 1.5 }).notes).toContain("Production had 1.5 CPUs, rounded up to 2.");
    expect(sized({ cpus: 16 })).toMatchObject({ cpus: 4 });
    expect(sized({ cpus: 16 }, { BUGFORK_MAX_CPUS: "8" }).notes).toContain("Production had 16 CPUs, limited to 8 by BUGFORK_MAX_CPUS.");
  });

  it("holds memory between the limits and gives both numbers", () => {
    expect(sized({ memoryMiB: 64 }).notes).toContain("Production had 64 MiB of memory, this VM has 512 MiB.");
    expect(sized({ memoryMiB: 65536 }).notes).toContain("Production had 65536 MiB of memory, this VM has 4096 MiB.");
    expect(sized({ memoryMiB: 1000.4 })).toMatchObject({ memoryMiB: 1000 });
  });

  it("uses the operator's size as set when none was recorded, or it is nonsense", () => {
    const nonsense = [undefined, {}, { cpus: NaN, memoryMiB: 0 }, { cpus: -1, memoryMiB: "512" }] as Environment["machine"][];
    for (const machine of nonsense) {
      const made = sized(machine, { BUGFORK_CPUS: "8", BUGFORK_MEMORY_GIB: "16" });
      expect(made).toMatchObject({ cpus: 8, memoryMiB: 16384 });
      expect(made.notes?.join()).toContain("CPU count was not recorded");
      expect(made.notes?.join()).toContain("memory was not recorded");
    }
  });
});

describe("settings and bundle shape", () => {
  it("rejects bad settings by name", () => {
    for (const raw of ["x", "[]", '"a"', "null", '{"a":1}', '{"a":""}']) {
      expect(() => loadConfig({ BUGFORK_REPLAY_IMAGES: raw })).toThrow("BUGFORK_REPLAY_IMAGES");
    }
    for (const name of ["BUGFORK_CPUS", "BUGFORK_MAX_CPUS"]) {
      for (const value of ["1.5", "65"]) expect(() => loadConfig({ [name]: value })).toThrow(name);
    }
    expect(() => loadConfig({ BUGFORK_MIN_MEMORY_MIB: "8192" })).toThrow("BUGFORK_MIN_MEMORY_MIB");
  });

  it("rejects a wrong environment and accepts none, or one without a machine", () => {
    const wrong = [
      null, [], {}, { services: {} }, { services: [{}] }, { services: [{ name: "a", image: 1 }] },
      { services: [], app: { image: 1 } }, { services: [], machine: 1 }, { services: [], machine: { cpus: "2" } },
      { services: [], machine: { cpus: 0 } }, { services: [], machine: { memoryMiB: -1 } }, { services: [], machine: { arch: "x86-64" } },
    ];
    for (const environment of wrong) expect(invalidBundle({ ...fixture(), environment })).toMatch(/^environment/);
    for (const environment of [undefined, services(TRIXIE), { services: [], machine: { cpus: 0.5, arch: "x64" } }]) {
      expect(invalidBundle({ ...fixture(), environment })).toBeUndefined();
    }
  });
});

describe("pipeline", () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });
  const calls = (method: string) => h!.control.server.calls.filter((c) => c.method === method).map((c) => c.request as any);
  const imports = () => calls("Disk.FromImage").map((r) => r.image);

  it("boots a different image for trixie and bookworm, at the recorded size", async () => {
    h = await harness({ env: MAP });
    const commit = umami().app.commit;
    const trixie = await h.captured(signed((b) => (b.environment!.machine = { cpus: 1.5, memoryMiB: 1536, arch: "arm64" }), umami));
    const bookworm = await h.captured(signed((b) => {
      b.id = "cap_01JGBOOKWORM00000000000000";
      b.environment!.services[0]!.image = BOOKWORM;
    }, umami));

    expect([...new Set(imports())]).toEqual([`${IMAGES[TRIXIE]}:${commit}`, IMAGES[BOOKWORM]]);
    const [first, second] = h.creates();
    expect(first.start.oci.disk).not.toBe(second.start.oci.disk);
    expect(Number(first.start.oci.size.cpus)).toBe(2);
    expect(Number(first.start.oci.size.memory)).toBe(1536 * 2 ** 20);
    expect(Number(second.start.oci.size.memory)).toBe(2 * 2 ** 30);

    expect(trixie.matched).toMatchObject({ image: `${IMAGES[TRIXIE]}:${commit}`, services: [TRIXIE], cpus: 2, memoryMiB: 1536 });
    expect(trixie.matched!.notes).toContain("Production ran on arm64, this VM runs on x64.");
    expect(bookworm.matched).toMatchObject({ image: IMAGES[BOOKWORM], services: [BOOKWORM], cpus: 2, memoryMiB: 2048 });
    expect(trixie.timeline[1]!.detail).toBe(`${IMAGES[TRIXIE]}:${commit} for ${TRIXIE}`);
    expect(trixie.timeline[2]!.detail).toContain("2 CPU, 1536 MiB");
  });

  it("fails without importing or booting anything when an image is not mapped", async () => {
    h = await harness({ env: { BUGFORK_APP_IMAGE: "app" } });
    await h.ingest(umami());
    await h.service.drain();
    const record = h.service.show(umami().id);
    expect(record.status).toBe("failed");
    expect(record.matched).toBeUndefined();
    expect(record.timeline.at(-1)).toMatchObject({ step: "image", ok: false });
    expect(record.timeline.at(-1)!.detail).toContain(TRIXIE);
    expect(h.creates()).toEqual([]);
    expect(imports()).toEqual([]);
  });

  it("records no match for a machine that never ran", async () => {
    h = await harness({ env: MAP, wrap: (vm) => Object.assign(vm, { waitRunning: () => Promise.reject(new Error("no worker")) }) });
    await h.ingest(umami());
    await h.service.drain();
    expect(h.service.show(umami().id)).toMatchObject({ status: "failed" });
    expect(h.service.show(umami().id).matched).toBeUndefined();
  });

  it("never imports a reference the bundle names", async () => {
    h = await harness({ env: MAP });
    const evil = "evil.example/app:latest";
    await h.captured(signed((b) => (b.environment!.app = { image: evil }), umami));
    await h.ingest(signed((b) => {
      b.id = "cap_01JGEVIL000000000000000000";
      b.environment!.services[0]!.image = evil;
    }, umami));
    await h.service.drain();
    expect([...new Set(imports())]).toEqual([`${IMAGES[TRIXIE]}:${umami().app.commit}`]);
  });

  it("prewarms each distinct operator reference once and keeps one disk per configured image", async () => {
    h = await harness({
      env: {
        BUGFORK_APP_IMAGE: "10.0.0.2:5000/umami-trixie",
        BUGFORK_REPLAY_IMAGES: JSON.stringify({ ...IMAGES, "node:22": IMAGES[BOOKWORM] }),
      },
    });
    await h.service.prewarm(["c1", "c2"]);
    expect(imports()).toEqual([`${IMAGES[TRIXIE]}:c1`, `${IMAGES[TRIXIE]}:c2`, IMAGES[BOOKWORM]]);
    expect([h.disks(), h.kept()]).toEqual([0, 2]);
  });

  it("notes another architecture, and nothing when it is the recorded one", async () => {
    h = await harness({ wrap: (vm) => Object.assign(vm, { architecture: async () => "x86-64" }) });
    const on = (id: string, arch: "x64" | "arm64") => signed((b) => {
      b.id = id;
      b.environment = { services: [], machine: { arch } };
    });
    const [first, second] = [on("cap_arm", "arm64"), on("cap_x64", "x64")];
    expect((await h.captured(first)).matched!.notes).toContain("Production ran on arm64, this VM runs on x64.");
    await h.service.discard(first.id);
    expect((await h.captured(second)).matched!.notes!.join()).not.toContain("Production ran on");
  });
});
