import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestRecord } from "@bugfork/contract";
import type { GuestRequest } from "../src/guest.ts";
import { valuesIn, withValue } from "../src/neighbours.ts";
import { fixture, harness, signed, type Harness } from "./harness.ts";

const at = "2026-12-30T10:00:00Z";
const request = (parts: object): RequestRecord => ({ ...fixture().trigger, query: {}, headers: {}, body: null, at, ...parts });
const names = (parts: object) => valuesIn(request(parts)).map((f) => `${f.kind} ${f.value} ${f.paths.map((p) => p.join(".")).join(" ")}`);

describe("values of a known kind", () => {
  it("are found in the query, the headers and the body", () => {
    expect(names({ query: { timezone: "America/Buenos_Aires" }, body: { user: { tz: "America/Buenos_Aires" } } })).toEqual(["time zone America/Buenos_Aires query.timezone body.user.tz"]);
    expect(names({ headers: { "cf-ipcountry": "CL", "accept-language": "ta-IN,ta;q=0.9" } })).toEqual(["country CL headers.cf-ipcountry", "locale ta-IN headers.accept-language"]);
    expect(names({ body: { locale: "ta" } })).toEqual(["locale ta body.locale"]);
  });
  it("are found and changed one by one in a repeated name", () => {
    const query = { timezone: ["Asia/Tokyo", "America/Buenos_Aires"] };
    expect(names({ query })).toEqual(["time zone Asia/Tokyo query.timezone.0", "time zone America/Buenos_Aires query.timezone.1"]);
    expect(withValue(request({ query }), [["query", "timezone", "1"]], "Europe/Paris").query).toEqual({ timezone: ["Asia/Tokyo", "Europe/Paris"] });
  });
  it("are not guessed from two letters, a path or a media type", () => {
    expect(names({ query: { sort: "id", state: "CA", file: "Reports/May" }, headers: { "content-type": "application/json" }, body: "Asia/Tokyo is nice" })).toEqual([]);
  });
  it("are replaced in every place, and the request itself stays", () => {
    const before = request({ query: { tz: "Asia/Tokyo" }, body: { list: [{ tz: "Asia/Tokyo" }] } });
    const after = withValue(before, valuesIn(before)[0]!.paths, "Asia/Seoul");
    expect([after.query, after.body]).toEqual([{ tz: "Asia/Seoul" }, { list: [{ tz: "Asia/Seoul" }] }]);
    expect(before.query.tz).toBe("Asia/Tokyo");
  });
});

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const ZONE = "America/Coyhaique";
const bundle = () => signed((b) => { b.trail = []; b.trigger = { ...b.trigger, method: "GET", query: { zone: ZONE }, headers: {}, body: null }; });
const bug = { status: 500, headers: { "x-capsule-fingerprint": fixture().error.fingerprint }, body: "" };
const zoneOf = (r: GuestRequest) => new URL(r.url).searchParams.get("zone")!;

/** `answers` says what one machine's app does with a zone; `seen` is what that machine got before. */
async function run(answers: (zone: string, where: "production" | "developer" | "fix", seen: string[]) => typeof bug | undefined) {
  const developers = new Set<string>(), points = new Map<string, boolean>(), seen = new Map<string, string[]>();
  let fixed = "";
  h = await harness({
    env: { BUGFORK_DIAGNOSE: "on", BUGFORK_DEV_IMAGE: "registry.invalid/ledgerly-dev" },
    app: {
      request(r, id) {
        if (r.role !== "trigger") return undefined;
        const before = seen.get(id) ?? [];
        seen.set(id, [...before, zoneOf(r)]);
        return answers(zoneOf(r), id === fixed ? "fix" : developers.has(id) ? "developer" : "production", before) ?? { status: 200 };
      },
      // The list comes from the real Node; everything else of the diagnosis has no debugger here.
      command: ({ command }) => command[2]?.includes("supportedValuesOf") ? { output: execFileSync(process.execPath, command.slice(1) as string[]).toString(), code: 0 } : command[2]?.includes("bugfork-probe") ? { output: "", code: 1 } : undefined,
    },
    wrap(vm) {
      const { create, capture, fork } = vm;
      vm.create = async (o) => { const id = await create.call(vm, o); if (o.labels.role === "control") developers.add(id); return id; };
      vm.capture = async (id, name) => { const p = await capture.call(vm, id, name); points.set(p, developers.has(id)); return p; };
      vm.fork = async (p, name, labels) => { const id = await fork.call(vm, p, name, labels); if (points.get(p)) developers.add(id); return id; };
      return vm;
    },
  });
  const record = await h.captured(bundle());
  return {
    record, found: record.neighbours?.[0],
    async verify() {
      fixed = (await h!.service.fork(record.id, "agent", "test")).machineId;
      return h!.service.verify(fixed);
    },
  };
}

describe("who else is affected", () => {
  it("counts only what fails in production and works for the developer", async () => {
    const broken = [ZONE, "Asia/Kolkata", "Europe/Kyiv"];
    const { found, record, verify } = await run((zone, where) =>
      broken.includes(zone) && where === "production" || zone === "Asia/Tokyo" || (where === "fix" && zone === "Europe/Kyiv") ? bug : undefined);
    expect(found).toMatchObject({ fields: ["query.zone"], reported: ZONE, affected: broken, failInBoth: 1, unstable: 0, otherError: 0 });
    expect(found!.tested).toBe(found!.known);
    expect(found!.tested).toBeGreaterThan(400);
    expect(found!.summary).toContain("1 of 3 values that fail");
    expect(record.timeline.find((s) => s.step === "neighbours")).toMatchObject({ ok: true });
    const checked = await verify();
    expect(checked).toMatchObject({ passed: true, neighbours: [{ affected: 3, tested: 3, stillFail: ["Europe/Kyiv"] }] });
    expect(checked.steps.at(-1)!.detail).toContain("1 of 3 affected values still fail");
    expect(h!.machines()).toHaveLength(1); // Only the fork with the fix.
  });

  it("does not blame the values that came after one that broke the app", async () => {
    const { found } = await run((zone, where, seen) => (where === "production" && (zone === ZONE || seen.includes("Asia/Seoul")) ? bug : undefined));
    expect(found!.affected).toEqual([ZONE]);
    expect(found!.unstable).toBeGreaterThan(50);
  });

  it("says nothing when the reported value depends on the order too", async () => {
    // Takes one request and refuses the next, as a second order with the same number.
    const { found } = await run((zone, where, seen) => (where === "production" ? (zone === ZONE ? bug : undefined) : seen.length ? { ...bug, status: 409 } : undefined));
    expect(found).toMatchObject({ affected: [], incomplete: expect.stringContaining("reported value") });
  });

  it("does not call the value unimportant when the request only fits a few", async () => {
    const fits = [ZONE, "America/Santiago"];
    const { found } = await run((zone, where) => (where === "production" || !fits.includes(zone) ? bug : undefined));
    expect(found!.affected).toEqual(fits);
    expect(found!.summary).toContain("1 of 2 values that fail");
    expect(found!.summary).toContain("more can be affected");
  });

  it("counts only the reported error, not a limit on requests", async () => {
    const limit = { status: 429, headers: {}, body: "" } as unknown as typeof bug;
    const { found } = await run((zone, where) => (where !== "production" ? undefined : zone === ZONE ? bug : zone === "Asia/Tokyo" ? limit : undefined));
    expect(found).toMatchObject({ affected: [ZONE], otherError: 1 });
  });
  it("says so when the value does not matter", async () => {
    const { found } = await run((_zone, where) => (where === "production" ? bug : undefined));
    expect(found!.summary).toContain("does not depend on this value");
  });
});

it("leaves alone what only looks like a time zone", async () => {
  h = await harness({
    env: { BUGFORK_DIAGNOSE: "on", BUGFORK_DEV_IMAGE: "registry.invalid/ledgerly-dev" },
    app: { command: ({ command }) => command[2]?.includes("supportedValuesOf") ? { output: execFileSync(process.execPath, command.slice(1) as string[]).toString(), code: 0 } : command[2]?.includes("bugfork-probe") ? { output: "", code: 1 } : undefined },
  });
  const record = await h.captured(signed((b) => { b.trail = []; b.trigger = { ...b.trigger, method: "GET", query: { file: "America/Private/Customer_844" }, headers: {}, body: null }; }));
  expect(record.neighbours ?? []).toEqual([]);
  expect(JSON.stringify(record.timeline)).not.toContain("Customer_844");
});
it("does nothing for a request without such a value", async () => {
  h = await harness({ env: { BUGFORK_DIAGNOSE: "on", BUGFORK_DEV_IMAGE: "registry.invalid/ledgerly-dev" } });
  const record = await h.captured();
  expect(record.neighbours).toBeUndefined();
  expect(record.timeline.some((s) => s.step === "neighbours")).toBe(false);
});
