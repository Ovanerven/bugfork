import type { BundleV1 } from "@bugfork/contract";
import { REPLAY } from "@bugfork/contract";
import { describe, expect, it } from "vitest";
import { cuts, search, sizes, without, type Place } from "../src/space.ts";
import { fixture } from "./harness.ts";

const request = (path: string) => ({ method: "GET" as const, path, query: {}, headers: {}, body: null, at: "2026-12-30T00:00:00Z" });
function bundle(): BundleV1 {
  return {
    ...fixture(),
    trigger: { ...request("/report"), query: { zone: "Mars/Base", page: "2" }, headers: { "x-forwarded-for": "1.2.3.4" } },
    trail: [request("/login"), request("/cart")],
    state: { tables: { users: [{ id: 1 }, { id: 2 }] }, flags: { beta: true }, config: {} },
  };
}
const ok = { status: 200, headers: {}, body: "{}" };
const bug = { status: 500, headers: { [REPLAY.fingerprintHeader]: fixture().error.fingerprint }, body: "" };
const place: Place = { layer: "version", what: "Node 20", image: "i", cpus: 2, memoryMiB: 2048 };
const same: Place = { ...place, layer: "machine", what: "as in production" };
const run = (fails: (b: BundleV1) => boolean, boot = async () => ok) =>
  search({ fork: async (b) => (fails(b) ? bug : ok), boot: async (p) => (p === same ? bug : boot()) }, bundle(), [place], same);
const matter = (s: Awaited<ReturnType<typeof run>>) => s.tried.filter((v) => v.outcome === "works").map((v) => v.what);

describe("the parts of a failure", () => {
  it("names every part, without a value from it", () => {
    const names = cuts(bundle()).map((c) => c.what);
    expect(names).toEqual(["query zone", "query page", "header x-forwarded-for", "users row 1", "users row 2", "flag beta"]);
  });
  it("leaves one out, and does not touch the original", () => {
    const from = bundle();
    expect(without(from, cuts(from).find((c) => c.what === "users row 1")!).state.tables).toEqual({ users: [{ id: 2 }] });
    expect(from).toEqual(bundle());
  });
  it("finds what matters and where else it fails, and always sends the earlier requests", async () => {
    const found = await run((b) => "zone" in b.trigger.query && b.trail.length === 2);
    expect(matter(found)).toEqual(["query zone", "Node 20"]);
    expect(found).toMatchObject({ forks: 7, skipped: 0 });
  });
  it("claims nothing when the failure does not come back by itself", async () => {
    expect(await run(() => false)).toMatchObject({ tried: [], incomplete: expect.stringContaining("did not come back") });
  });
  it("says nothing about other machines when a new one like production's works", async () => {
    const found = await search({ fork: async () => bug, boot: async () => ok }, bundle(), [place], same);
    expect(found.tried.some((v) => v.layer === "version")).toBe(false);
    expect(found.incomplete).toContain("like production's");
  });
  it("does not take a redirect to the login page for a request that works", async () => {
    const login = { status: 302, headers: { location: "/login" }, body: "" };
    const tools = { fork: async (b: BundleV1) => (b.trigger.headers["x-forwarded-for"] ? bug : login), boot: async () => bug };
    expect(matter(await search(tools, bundle(), [], same))).toEqual([]);
    const right = { at: "", status: 302, body: "", location: "/done?id=1" };
    expect(matter(await search(tools, bundle(), [], same, right))).toEqual([]);
    expect(matter(await search(tools, bundle(), [], same, { ...right, location: "/login?next=2" }))).toEqual(["header x-forwarded-for"]);
  });
  it("skips a header the app would get anyway", () => {
    const post = bundle();
    Object.assign(post.trigger, { method: "POST", body: { a: 1 }, headers: { "content-type": "application/json", host: "x" } });
    expect(cuts(post).filter((c) => c.what.startsWith("header"))).toEqual([]);
  });
  it("keeps apart another error and a machine that did not start", async () => {
    const other = await search({ fork: async (b) => (Object.keys(b.trigger.query).length < 2 ? { ...ok, status: 404 } : bug), boot: async (p) => { if (p === same) return bug; throw new Error("no room"); } }, bundle(), [place], same);
    expect(other.tried.slice(0, 2).map((v) => v.outcome)).toEqual(["other", "other"]);
    expect(other.tried.at(-1)).toMatchObject({ outcome: "not-run", detail: "no room" });
  });
});

it("tries half and double the machine, within the limits", () => {
  expect(sizes({ cpus: 2, memoryMiB: 2048 }, { maxCpus: 4, minMemoryMiB: 512, maxMemoryMiB: 4096 }).map((p) => p.what)).toEqual(["1 CPU", "4 CPUs", "1024 MiB of memory", "4096 MiB of memory"]);
  expect(sizes({ cpus: 1, memoryMiB: 512 }, { maxCpus: 1, minMemoryMiB: 512, maxMemoryMiB: 512 })).toEqual([]);
});
