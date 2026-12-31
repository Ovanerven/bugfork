import { createHash, createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { fingerprint, sign, verify } from "../src/index.ts";
import { ctx, failure, options, record, sdk } from "./fixture.ts";

afterEach(() => { vi.unstubAllGlobals(); });

it("fingerprints relative in-app frames independently of build root, line numbers or message", () => {
  const err = failure();
  const expected = createHash("sha1").update("InvoiceTotalNegativeError|src/billing.ts:assertNonNegative").digest("hex");
  expect(fingerprint(err, "/demo")).toBe(expected);
  err.stack = err.stack!.replaceAll("/demo", "/vm/demo").replace("22:11", "190:99").replace(err.message, "other");
  expect(fingerprint(err, "/vm/demo")).toBe(expected);
  err.name = "DifferentError";
  expect(fingerprint(err, "/vm/demo")).not.toBe(expected);
});

it("signs canonical JSON and verifies after a JSON round trip and key reorder", async () => {
  const bundle = await sdk().capture(failure(), ctx);
  const { signature, ...unsigned } = bundle;
  const canonical = JSON.stringify(unsigned, (_k, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
  expect(signature).toBe(createHmac("sha256", options.ingestSecret).update(canonical).digest("base64"));
  expect(sign(unsigned, options.ingestSecret)).toBe(signature);
  expect(verify(JSON.parse(JSON.stringify(bundle)), options.ingestSecret)).toBe(true);
  expect(verify({ ...bundle, app: { runtime: "node22", name: "ledgerly", commit: "a1b2c3" } }, options.ingestSecret)).toBe(true);
  expect(verify({ ...bundle, subjects: ["other"] }, options.ingestSecret)).toBe(false);
  expect(verify(bundle, "other")).toBe(false);
  expect(verify({ ...bundle, signature: "short" }, options.ingestSecret)).toBe(false);
});

it("delivers signed JSON, with a timeout, a matching header, and no credentials in the body", async () => {
  const transport = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", transport);
  const onBundle = vi.fn();
  const bundle = await sdk({ sample: 1, onBundle }).capture(failure(), ctx);
  const [url, init] = transport.mock.calls[0]!;
  expect(url).toBe(options.endpoint);
  expect(init.method).toBe("POST");
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(init.headers).toEqual({ "content-type": "application/json", "x-capsule-signature": bundle.signature });
  expect(JSON.parse(String(init.body))).toEqual(bundle);
  expect(init.body).not.toMatch(/test-ingest|test-subject|demo@example/);
  expect(bundle.id).toMatch(/^cap_[0-9A-HJKMNP-TV-Z]{26}$/);
  expect(onBundle).toHaveBeenCalledWith(bundle);
});

it("keeps a bounded LRU of isolated trails, oldest first, and detaches both inputs and results", async () => {
  const c = sdk({ maxTrail: 2, maxSessions: 2 });
  const req = { ...record("/b"), body: { count: 1 } };
  c.recordRequest("t1", record("/a"));
  c.recordRequest("t1", req);
  c.recordRequest("t1", record("/c"));
  req.body.count++;
  c.recordRequest("t2", record("/other"));
  const first = await c.capture(failure(), ctx);
  expect(first.trail.map(r => r.path)).toEqual(["/b", "/c"]);
  expect(first.trail[0]?.body).toEqual({ count: 1 });
  first.trail[0]!.body = {};
  c.recordRequest("t3", record("/new"));
  expect((await c.capture(failure(), ctx)).trail[0]?.body).toEqual({ count: 1 });
  expect((await c.capture(failure(), { ...ctx, sessionKey: "t2" })).trail).toEqual([]);
});

it("caps maxTrail at 20, and supports disabling the trail", async () => {
  for (const limit of [100, 0]) {
    const c = sdk({ maxTrail: limit });
    for (let i = 0; i < 21; i++) c.recordRequest("t1", record("/" + i));
    expect((await c.capture(failure(), ctx)).trail.length).toBe(Math.min(limit, 20));
  }
});

it("isolates failed providers, ingest errors and rejected or throwing hooks", async () => {
  const onError = vi.fn(() => { throw new Error("hook failed"); });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError")));
  const c = sdk({ sample: 1, onError, onBundle: async () => { throw new Error("bundle hook failed"); } });
  c.state("bad", async () => { throw new Error("db failed"); });
  c.state("good", async ({ sessionKey }) => ({ tenants: [{ id: sessionKey }] }));
  for (let i = 0; i < 2; i++) {
    const bundle = await c.capture(failure(), ctx);
    expect(verify(bundle, options.ingestSecret)).toBe(true);
    expect(bundle.state.tables.tenants).toEqual([{ id: "t1" }]);
  }
  expect(onError).toHaveBeenCalledTimes(6);
});

it("fails closed on unreadable input: reports and sends nothing", async () => {
  const transport = vi.fn();
  vi.stubGlobal("fetch", transport);
  const onError = vi.fn(async () => { throw new Error("diagnostic failed"); });
  const c = sdk({ onError, sample: 1 });
  const trigger = { ...record(), body: { get field() { throw new Error("unreadable"); } } };
  c.recordRequest("t1", trigger);
  expect(c.start(failure(), { ...ctx, trigger })).toBeUndefined();
  // Unreadable only after the body promise resolves: there is an id, but still no bundle.
  expect(await c.capture(failure(), { ...ctx, trigger: Promise.resolve(trigger) })).toBeUndefined();
  expect(onError).toHaveBeenCalledTimes(3);
  expect(transport).not.toHaveBeenCalled();
});

it("skips oversized entries and incompatible methods without evicting good records", async () => {
  const onError = vi.fn();
  const c = sdk({ onError, maxTrail: 1 });
  c.recordRequest("t1", record("/good"));
  c.recordRequest("t1", record("/" + "a".repeat(17_000)));
  c.recordRequest("t1", { ...record(), method: "HEAD" } as unknown as ReturnType<typeof record>);
  expect((await c.capture(failure(), ctx)).trail.map(r => r.path)).toEqual(["/good"]);
  expect(onError).toHaveBeenCalledTimes(2);
});

it("normalises Windows stacks and handles error-shaped telemetry objects", () => {
  const err = { name: failure().name, stack: "    at assertNonNegative (C:\\work\\src\\billing.ts:12:34)" };
  expect(fingerprint(err, "C:\\work")).toBe(fingerprint(failure(), "/demo"));
});
