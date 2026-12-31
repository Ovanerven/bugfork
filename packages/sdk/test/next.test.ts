import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { next } from "../src/adapters/next.ts";
import { fingerprint, verify } from "../src/index.ts";
import { machineFacts } from "../src/machine.ts";
import { ctx, failure, options, sdk } from "./fixture.ts";

afterEach(() => vi.unstubAllEnvs());

const req = {
  method: "GET", path: "/stats?timezone=America%2FBuenos_Aires",
  headers: { authorization: "Bearer example", accept: ["application/json"], unused: undefined },
};

it("captures Next metadata and signed public environment data without credentials", async () => {
  const onBundle = vi.fn();
  const c = sdk({ onBundle, policy: { keep: ["query.timezone", "environment.services.facts.legacyTimezoneAliases"] } });
  c.environment(async () => ({
    services: [{ name: "postgres", image: "postgres:17.12-trixie", version: "PostgreSQL 17.12",
      facts: { legacyTimezoneAliases: "absent", token: "private", notes: "private" } }],
    app: { node: "22" },
  }));
  await next(c)(failure(), req);
  await c.flush();
  const bundle = onBundle.mock.calls[0]![0];
  expect(verify(bundle, options.ingestSecret)).toBe(true);
  expect(bundle.trigger).toMatchObject({ path: "/stats", query: { timezone: "America/Buenos_Aires" }, headers: {}, body: null });
  expect(bundle.environment).toEqual({ services: [{ name: "postgres", image: "postgres:17.12-trixie",
    version: "PostgreSQL 17.12", facts: { legacyTimezoneAliases: "absent" } }], app: { node: "22" }, machine: machineFacts() });
  expect(JSON.stringify(bundle)).not.toMatch(/Bearer|private/);
});

it("keeps only the machine with a missing or failed environment provider, without losing the capture", async () => {
  const onError = vi.fn();
  const c = sdk({ onError });
  const machine = { services: [], machine: machineFacts() };
  expect((await c.capture(failure(), ctx)).environment).toEqual(machine);
  c.environment(async () => { throw new Error("offline"); });
  const bundle = await c.capture(failure(), ctx);
  expect(onError).toHaveBeenCalledOnce();
  expect(bundle.environment).toEqual(machine);
  expect(verify(bundle, options.ingestSecret)).toBe(true);
});

it("writes only the replay fingerprint and never sends the bundle", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bugfork-next-"));
  try {
    const file = join(dir, "last-error");
    vi.stubEnv("CAPSULE_MODE", "replay").stubEnv("CAPSULE_ERROR_FILE", file);
    const c = sdk();
    const capture = vi.spyOn(c, "start");
    const hook = next(c, { appRoot: options.appRoot });
    const id = "baffdb0e-1669-4906-8064-75afab193ebf";
    await hook(failure(), req);
    await hook(failure(), { ...req, headers: { "x-capsule-request-id": id } });
    for (const path of [file, file + "." + id]) {
      expect(await readFile(path, "utf8")).toBe(fingerprint(failure(), options.appRoot));
    }
    expect(capture).not.toHaveBeenCalled();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
