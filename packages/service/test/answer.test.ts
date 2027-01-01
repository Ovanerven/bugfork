import { afterEach, describe, expect, it } from "vitest";
import { compare, type Answer, type Reference } from "../src/answer.ts";
import type { GuestRequest } from "../src/guest.ts";
import type { Vm } from "../src/vm.ts";
import { fixture, harness, type Harness } from "./harness.ts";

const at = "2027-01-01T10:00:00.000Z", later = "2027-01-01T10:00:09.000Z", nextDay = "2027-01-02T12:00:00.000Z";
const say = (body: unknown, more: Partial<Answer> = {}): Answer => ({ at, status: 200, body: typeof body === "string" ? body : JSON.stringify(body), ...more });
const twice = (a: unknown, b = a): Reference => ({ from: "dev-environment", answers: [say(a), say(b, { at: later })] });
const check = (reference: Reference, got: unknown, more: Partial<Answer> = {}) => compare(reference, say(got, { at: nextDay, ...more }));

describe("comparing answers", () => {
  it("names the field that differs, with both values, whatever the order of the fields", () => {
    const working = twice({ at: "2025-04-03T16:00", for: { name: "maya", seats: [1, 2] } });
    expect(check(working, { for: { seats: [1, 2], name: "maya" }, at: "2025-04-03T16:00" })).toMatchObject({ result: "same" });
    expect(check(working, { at: "2025-04-03T04:00", for: { name: "maya", seats: [1, 3] } })).toMatchObject({
      result: "different",
      differences: [{ field: "at", got: '"2025-04-03T04:00"', working: '"2025-04-03T16:00"' }, { field: "for.seats[1]", got: "3", working: "2" }],
    });
  });

  it("sees a field that is missing, one that is new, and a list of another length", () => {
    const fields = (got: unknown) => check(twice({ a: 1, list: [1] }), got).differences?.map((d) => [d.field, d.got, d.working]);
    expect(fields({ list: [1] })).toEqual([["a", "missing", "1"]]);
    expect(fields({ a: 1, list: [1, 2], constructor: 1 })).toEqual([["list[1]", "2", "missing"], ["constructor", "1", "missing"]]);
  });

  it("leaves out what the working copy does not repeat, but not its type", () => {
    const working = twice({ id: "x1", total: 5 }, { id: "x2", total: 5 });
    expect(check(working, { id: "y", total: 5 })).toMatchObject({ result: "same", leftOut: ["id"] });
    expect(check(working, { id: "y", total: 6 })).toMatchObject({ result: "different", leftOut: ["id"] });
    expect(check(working, { total: 5 })).toMatchObject({ result: "different", differences: [{ field: "id", got: "missing" }] });
  });

  it("lets the time and today's date move along, and no other date", () => {
    const working = twice({ today: "2027-01-01", now: at, day: "2026-05-05" }, { today: "2027-01-01", now: later, day: "2026-05-05" });
    expect(check(working, { today: "2027-01-02", now: nextDay, day: "2026-05-05" })).toMatchObject({ result: "same", leftOut: ["today", "now"] });
    expect(check(working, { today: "2026-12-31", now: nextDay, day: "2026-05-05" }).differences?.map((d) => d.field)).toEqual(["today"]);
  });

  it("does not pass a redirect or another address for an answer that worked", () => {
    expect(check(twice({}), "", { status: 302, location: "/login" })).toMatchObject({ result: "different", differences: [{ field: "HTTP status", got: "302", working: "200" }] });
    const to = (location: string) => say("", { status: 302, location });
    const redirects = (a: string, b: string, got: string) => compare({ from: "dev-environment", answers: [to(a), to(b)] }, to(got));
    expect(redirects("/a", "/a", "/login")).toMatchObject({ result: "different", differences: [{ field: "Location header.to", got: '"/login"', working: '"/a"' }] });
    // A token that is new each time does not hide that the page is another one, and is not shown.
    expect(redirects("/reset?token=aaa111", "/reset?token=bbb222", "/reset?token=ccc333")).toMatchObject({ result: "same", leftOut: ["Location header.query.token"] });
    const login = redirects("/reset?token=aaa111", "/reset?token=bbb222", "/login");
    expect(login.result).toBe("different");
    expect(JSON.stringify([login, redirects("/reset?token=aaa111", "/reset?token=aaa111", "/reset?token=ccc333")])).not.toMatch(/aaa111|ccc333/);
    // Also where the text itself cannot be compared.
    expect(check(twice("<p>1", "<p>2"), "", { status: 302 }).result).toBe("different");
  });

  it("compares other text as a whole, and shows where it starts to differ", () => {
    const page = `<p>${"x".repeat(500)}`;
    expect(check(twice(page), page).result).toBe("same");
    expect(check(twice(`${page}Sign in`), `${page}Oops`).differences![0]!.got).toMatch(/^…x{40}Oops$/);
    expect(check(twice({ a: 1 }), "<p>").differences).toEqual([{ field: "the body", got: "not JSON", working: "JSON" }]);
  });

  it("says why there is nothing to compare", () => {
    const why = (c: ReturnType<typeof compare>) => [c.result, c.message];
    expect(why(compare(undefined, say("")))).toEqual(["not-compared", expect.stringContaining("no working copy answered")]);
    expect(why(check(twice("<p>1", "<p>2"), "<p>3"))).toEqual(["not-compared", expect.stringContaining("not give the same text twice")]);
    expect(why(check(twice({ id: 1 }, { id: 2 }), { id: 3 }))).toEqual(["not-compared", expect.stringContaining("nothing in the answer stays the same")]);
    expect(compare({ from: "no-history", answers: [say(""), say("", { status: 404 })] }, say("")).result).toBe("not-compared");
  });

  it("does not hold another answer against a fix when the working copy had no earlier requests", () => {
    const empty: Reference = { from: "no-history", answers: [say({ total: 0 }), say({ total: 0 }, { at: later })] };
    expect(check(empty, { total: 850 })).toMatchObject({ result: "not-compared", message: expect.stringContaining("earlier requests"), differences: [{ field: "total" }] });
    expect(check(empty, { total: 0 }).result).toBe("same");
  });

  it("hides secrets in every value it shows", () => {
    const answer = (secret: string) => ({ apiKey: secret, note: `Bearer ${secret}`, deep: { password: secret, id: secret.length } });
    const shown = JSON.stringify(check(twice(answer("hunter2hunter2")), answer("swordfish")));
    expect(shown).toContain('"field":"deep.id","got":"9","working":"14"');
    expect(shown).not.toMatch(/hunter2|swordfish/);
    const key = `sk_${"a1b2c3d4".repeat(8)}`;
    expect(JSON.stringify(check(twice(`<p>${key} one`), `<p>${key} two`))).not.toContain("a1b2c3d4");
  });
});

describe("verify and the answer", () => {
  let h: Harness;
  afterEach(async () => h.close());
  const DEV = { BUGFORK_DEV_IMAGE: "registry.invalid/ledgerly-dev" };

  /** The developer's machines count their answers, as a database does. A fork answers what `next` holds once it is set. */
  async function world(working: (n: number) => { status?: number; body?: string }, wrap?: (vm: Vm) => Vm) {
    const next: { status?: number; body?: string } = {};
    const developers = new Map<string, number>(), points = new Map<string, number>();
    const asked: { machine: string; role: GuestRequest["role"] }[] = [];
    h = await harness({
      env: DEV,
      app: {
        request(request, machine) {
          if (developers.has(machine)) asked.push({ machine, role: request.role });
          if (request.role !== "trigger") return undefined;
          if (!developers.has(machine)) return next.body === undefined ? undefined : next;
          developers.set(machine, developers.get(machine)! + 1);
          return working(developers.get(machine)!);
        },
      },
      wrap(vm) {
        const { create, capture, fork } = vm;
        vm.create = async (o) => { const id = await create.call(vm, o); if (o.labels.role === "control") developers.set(id, 0); return id; };
        vm.capture = async (id, name) => { const point = await capture.call(vm, id, name); if (developers.has(id)) points.set(point, developers.get(id)!); return point; };
        vm.fork = async (point, name, labels) => { const id = await fork.call(vm, point, name, labels); if (points.has(point)) developers.set(id, points.get(point)!); return id; };
        return wrap?.(vm) ?? vm;
      },
    });
    const { id } = await h.captured();
    const { machineId } = await h.service.fork(id, "agent", "claude");
    const verify = (body?: unknown) => h.api("POST", `/api/forks/${machineId}/verify`, body);
    return { id, machineId, next, verify, asked };
  }

  it("passes the working copy's answer and no other one, unless a person accepts it", async () => {
    const { id, machineId, next, verify } = await world((n) => ({ status: 200, body: `{"order":${n},"total":850,"token":"s3cret-value"}` }));
    next.status = 200;
    next.body = '{"order":7,"total":850,"token":"s3cret-value"}';
    expect((await verify()).body).toMatchObject({ passed: true, answer: { result: "same", leftOut: ["order"] } });

    next.body = '{"order":7,"total":85,"token":"s3cret-value"}';
    const wrong = (await verify()).body;
    expect(wrong).toMatchObject({ passed: false, reproduced: false, status: 200, answer: { result: "different", differences: [{ field: "total", got: "85", working: "850" }] } });
    expect(wrong.answer.message).toContain(`bugfork verify ${machineId} --accept-answer`);
    expect(h.service.show(id).timeline.at(-1)).toMatchObject({ ok: false, detail: `fix check in ${machineId}: failed, HTTP 200, another answer than a working copy` });

    expect((await verify({ acceptAnswer: "yes" })).status).toBe(400);
    expect((await verify({ acceptAnswer: true })).body).toMatchObject({ passed: true, answer: { result: "different", accepted: true, message: expect.stringContaining("--accept-answer by") } });
    // The answers themselves are in no API answer and no log.
    for (const path of ["/api/capsules", `/api/capsules/${id}`, "/api/audit"]) expect(JSON.stringify((await h.api("GET", path)).body)).not.toMatch(/s3cret|total\W+850/);
  });

  it("asks a second fork, which goes through what a fix goes through", async () => {
    const { asked } = await world(() => ({ status: 200, body: "{}" }));
    const [first, second] = [...new Set(asked.map((a) => a.machine))].map((m) => asked.filter((a) => a.machine === m).map((a) => a.role));
    expect(first).toEqual(["health", "seed", "trail", "trail", "trigger"]);
    expect(second).toEqual(["trail", "trail", "trigger", "health", "seed", "trail", "trail", "trigger"]);
  });

  it("waits for the working copy's answer, also while another process asks for it", async () => {
    const { id, next, verify } = await world(() => ({ status: 200, body: '{"total":850}' }));
    Object.assign(next, { status: 200, body: '{"total":85}' });
    const { reference } = h.service.require(id).internal;
    const set = (to: typeof reference, owner?: { pid: number }) => h.service.store.update(id, ({ internal }) => void Object.assign(internal, { reference: to, owner }));
    set(undefined, { pid: process.ppid });
    const checked = verify();
    await new Promise((later) => setTimeout(later, 400));
    set(reference);
    expect((await checked).body).toMatchObject({ passed: false, answer: { result: "different" } });
  });

  it("does not compare when told to expect another status, and says so", async () => {
    const { next, verify } = await world(() => ({ status: 200, body: "{}" }));
    Object.assign(next, { status: 409, body: "{}" });
    expect((await verify({ expectStatus: 409 })).body).toMatchObject({ passed: true, answer: { result: "not-compared", message: expect.stringContaining("told to expect HTTP 409") } });
  });

  it("does not pass a redirect where the working copy answers 200", async () => {
    const { next, verify } = await world(() => ({ status: 200, body: "{}" }));
    Object.assign(next, { status: 302, body: "" });
    expect((await verify()).body).toMatchObject({ passed: false, status: 302, answer: { result: "different" } });
  });

  it("still passes when the working copy cannot be asked twice, and forgets the answers on expiry", async () => {
    const { id, next, verify } = await world((n) => ({ status: 200, body: `{"n":${n}}` }), (vm) => {
      const { fork } = vm;
      vm.fork = async (...a) => { if (a[2]?.role === "control" && a[1].includes("control") && h.seen.filter((s) => s.request.role === "trigger").length >= 3) throw new Error("no room"); return fork.apply(vm, a); };
      return vm;
    });
    Object.assign(next, { status: 200, body: '{"n":1}' });
    expect((await verify()).body).toMatchObject({ passed: true, answer: { result: "not-compared", message: expect.stringContaining("no room") } });
    expect(h.service.require(id).internal.reference).toBeDefined();
    await h.service.sweep(Date.now() + 8 * 86_400_000);
    expect(h.service.require(id).internal.reference).toBeUndefined();
  });
});
