import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import expressApp, { type ErrorRequestHandler } from "express";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { verify, type Bugfork, type BugforkOptions, type BundleV1, type CaptureContext } from "../src/index.ts";
import { express } from "../src/adapters/express.ts";
import { hono, type HonoOptions } from "../src/adapters/hono.ts";
import { withBugfork as lambda } from "../src/adapters/lambda.ts";
import { next } from "../src/adapters/next.ts";
import { BugforkSpanProcessor } from "../src/adapters/otel.ts";
import { wrapCaptureException } from "../src/adapters/posthog.ts";
import { beforeSend } from "../src/adapters/sentry.ts";
import { ctx, failure, options, record, sdk } from "./fixture.ts";

const servers: Server[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const server of servers.splice(0)) { server.closeAllConnections(); server.close(); }
});

async function listening(server: Server) {
  servers.push(server);
  if (!server.listening) await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

/** Calls beforeSend the way Sentry does: later, from the context captureException ran in. */
function sentry(bugfork: Bugfork) {
  const send = beforeSend(bugfork);
  const events: Promise<{ tags?: Record<string, unknown> }>[] = [];
  return {
    events,
    captureException(error: unknown) {
      const event = { event_id: randomUUID().replaceAll("-", ""), tags: {} as Record<string, unknown> };
      events.push(new Promise(setImmediate).then(() => send(event, { originalException: error })));
    },
  };
}

type Order = "sentry" | "sentry-first" | "adapter-first";
interface Setup extends Partial<BugforkOptions> {
  order?: Order;
  http?: Pick<HonoOptions, "waitUntil">;
  setup?: (bugfork: Bugfork) => void;
}

/** A real app over a real listener. POST /plan succeeds, GET /preview throws. */
async function app(kind: "hono" | "express", { order = "sentry", http = {}, setup, ...overrides }: Setup = {}) {
  const bundles: BundleV1[] = [];
  const errors: unknown[] = [];
  const bugfork = sdk({
    policy: { keep: ["body.plan", "headers.x-tenant-id", "rows.tenant", "rows.plan"] },
    onBundle: bundle => bundles.push(bundle), onError: error => errors.push(error), ...overrides,
  });
  if (setup) setup(bugfork);
  else bugfork.state("rows", ({ sessionKey }) => ({ rows: [{ tenant: sessionKey }] }));
  const tracker = sentry(bugfork);
  const boom = () => { throw failure(); };
  let url: string;
  if (kind === "hono") {
    const hooks = hono(bugfork, { sessionKey: c => c.req.header("x-tenant-id")!, ...http });
    const server = new Hono();
    server.use("*", hooks.middleware);
    server.onError(async (error, c) => {
      if (order === "sentry-first") tracker.captureException(error);
      const response = order === "sentry" ? c.json({}, 500) : await hooks.onError(error, c);
      if (order !== "sentry-first") tracker.captureException(error);
      return response;
    });
    server.post("/plan", async c => c.json(await c.req.json()));
    server.get("/preview", boom);
    url = await listening(serve({ fetch: server.fetch, port: 0, hostname: "127.0.0.1" }) as Server);
  } else {
    const hooks = express(bugfork, { sessionKey: req => String(req.headers["x-tenant-id"]), ...http });
    const report: ErrorRequestHandler = (error, _req, _res, pass) => { tracker.captureException(error); pass(error); };
    const respond: ErrorRequestHandler = (_error, _req, res, _next) => {
      res.status(500).json({ capsuleId: res.locals.capsuleId });
    };
    const server = expressApp();
    server.use(expressApp.json(), hooks.middleware);
    server.post("/plan", (req, res) => { res.json(req.body); });
    server.get("/preview", boom);
    if (order === "sentry") server.use(report, respond);
    else if (order === "sentry-first") server.use(report, hooks.errorMiddleware, respond);
    else server.use(hooks.errorMiddleware, report, respond);
    url = await listening(server.listen(0, "127.0.0.1"));
  }
  const request = (path: string, tenant = "t1", body?: unknown) => fetch(url + path, {
    method: body ? "POST" : "GET",
    headers: { "x-tenant-id": tenant, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  async function finished() {
    const events = await Promise.all(tracker.events);
    await bugfork.flush();
    return events;
  }
  return { bugfork, bundles, errors, tracker, request, finished };
}

const kinds = ["hono", "express"] as const;

it.each(kinds)("Sentry alone in %s captures the real request, trail and rows", async kind => {
  const { bundles, request, finished, errors } = await app(kind);
  await (await request("/plan", "t1", { plan: "starter" })).text();
  await (await request("/preview")).text();
  const [event] = await finished();
  expect(errors).toEqual([]);
  expect(bundles).toHaveLength(1);
  const bundle = bundles[0]!;
  expect(event!.tags).toEqual({ capsule_id: bundle.id });
  expect(bundle.trigger).toMatchObject({ method: "GET", path: "/preview", headers: { "x-tenant-id": "t1" } });
  expect(bundle.trail).toMatchObject([{ method: "POST", path: "/plan", body: { plan: "starter" }, status: 200 }]);
  expect(bundle.state.tables.rows).toEqual([{ tenant: "t1" }]);
  expect(bundle.trace.source).toBe("sentry");
  // The handled error stays out of the next failure's trail.
  await (await request("/preview")).text();
  await finished();
  expect(bundles[1]!.trail).toHaveLength(1);
});

it.each(kinds.flatMap(kind => (["sentry-first", "adapter-first"] as const).map(order => [kind, order] as const)))(
  "makes one bundle for the %s adapter plus Sentry (%s)", async (kind, order) => {
    const { bundles, request, finished, tracker } = await app(kind, { order });
    const body = await (await request("/preview")).json() as { capsuleId: string };
    expect(tracker.events).toHaveLength(1);
    const [event] = await finished();
    expect(bundles).toHaveLength(1);
    expect(body.capsuleId).toBe(bundles[0]!.id);
    expect(event!.tags).toEqual({ capsule_id: bundles[0]!.id });
  });

it.each(kinds)("answers in %s while a provider hangs and ingest never replies", async kind => {
  const endpoint = await listening(createServer(() => {}).listen(0, "127.0.0.1"));
  const { bundles, errors, request, finished } = await app(kind, {
    order: "adapter-first", endpoint, sample: 1, providerTimeoutMs: 500, timeoutMs: 500,
    setup: bugfork => {
      bugfork.state("stuck", () => new Promise(() => {}));
      bugfork.state("rows", () => ({ rows: [{ tenant: "t1" }] }));
    },
  });
  const started = performance.now();
  const response = await request("/preview");
  await response.text();
  expect(performance.now() - started).toBeLessThan(400);
  expect(response.status).toBe(500);
  expect(bundles).toEqual([]);
  await finished();
  expect(bundles[0]!.state.tables.rows).toEqual([{ tenant: "t1" }]);
  expect(errors.map(String)).toEqual([
    expect.stringContaining("State provider stuck timed out"), expect.stringMatching(/timeout|abort/i),
  ]);
});

it.each(kinds)("keeps concurrent tenants apart in %s", async kind => {
  let release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  let waiting = 0;
  const { bundles, request, finished } = await app(kind, {
    order: "adapter-first",
    setup: bugfork => bugfork.state("rows", async ({ sessionKey }) => {
      if (++waiting === 2) release();
      await gate;
      return { rows: [{ tenant: sessionKey }] };
    }),
  });
  await (await request("/plan", "a", { plan: "plan_a" })).text();
  await (await request("/plan", "b", { plan: "plan_b" })).text();
  const responses = await Promise.all(["a", "b"].map(async tenant =>
    (await request("/preview", tenant)).json() as Promise<{ capsuleId: string }>));
  await finished();
  for (const [index, tenant] of ["a", "b"].entries()) {
    const bundle = bundles.find(b => b.id === responses[index]!.capsuleId)!;
    expect(bundle.trigger.headers["x-tenant-id"]).toBe(tenant);
    expect(bundle.trail).toMatchObject([{ body: { plan: "plan_" + tenant } }]);
    expect(bundle.state.tables.rows).toEqual([{ tenant }]);
  }
});

const exceptionSpan = (error = failure()) => ({
  spanContext: () => ({ traceId: "a".repeat(32) }),
  events: [{ name: "exception", attributes: {
    "exception.type": error.name, "exception.message": error.message, "exception.stacktrace": error.stack,
  } }],
});

it("sends nothing and reports when Sentry, PostHog or OTel have no request", async () => {
  const transport = vi.fn();
  vi.stubGlobal("fetch", transport);
  const onError = vi.fn();
  const bugfork = sdk({ sample: 1, onError });
  const event = { event_id: "e1", tags: { kept: true } };
  expect(await beforeSend(bugfork)(event, { originalException: failure() })).toBe(event);
  expect(event.tags).toEqual({ kept: true });
  const client = { captureException: vi.fn(() => "sent") };
  expect(wrapCaptureException(bugfork, client)(failure())).toBe("sent");
  const processor = new BugforkSpanProcessor(bugfork);
  processor.onStart({});
  processor.onEnd(exceptionSpan());
  await processor.forceFlush();
  expect(onError).toHaveBeenCalledTimes(3);
  expect(String(onError.mock.calls[0]![0])).toContain("No request in context");
  expect(transport).not.toHaveBeenCalled();
  // An onError that sends to Sentry must not loop through beforeSend.
  await beforeSend(bugfork)({ event_id: "e2" }, { originalException: onError.mock.calls[0]![0] });
  expect(onError).toHaveBeenCalledTimes(3);
});

it("gives a burst of equal errors five bundles, then more after a minute", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const onBundle = vi.fn();
  const onError = vi.fn();
  const bugfork = sdk({ onBundle, onError, maxConcurrent: 25 });
  const ids = Array.from({ length: 25 }, () => bugfork.start(failure(), ctx)!.id);
  await bugfork.flush();
  expect(onBundle).toHaveBeenCalledTimes(5);
  expect(new Set(ids).size).toBe(5);
  expect(ids.slice(5)).toEqual(Array(20).fill(ids[4]));
  expect(onError).not.toHaveBeenCalled();
  const other = Object.assign(failure(), { name: "OtherError" });
  expect(ids).not.toContain(bugfork.start(other, ctx)!.id);
  vi.advanceTimersByTime(60_000);
  expect(ids).not.toContain(bugfork.start(failure(), ctx)!.id);
  await bugfork.flush();
  expect(onBundle).toHaveBeenCalledTimes(7);
});

it("skips and reports captures beyond the concurrency limit", async () => {
  let release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const onError = vi.fn();
  const bugfork = sdk({ onError, maxConcurrent: 2 });
  bugfork.state("slow", async () => { await gate; return {}; });
  const running = [bugfork.start(failure(), ctx), bugfork.start(failure(), ctx)];
  expect(running.every(Boolean)).toBe(true);
  expect(bugfork.start(failure(), ctx)).toBeUndefined();
  expect(onError).toHaveBeenCalledOnce();
  release();
  await bugfork.flush();
  expect(bugfork.start(failure(), ctx)).toBeDefined();
});

const slowRows = (bugfork: Bugfork) => bugfork.state("rows", () => new Promise(done => setTimeout(done, 100, {})));

it.each(kinds)("finishes before %s answers on serverless", async kind => {
  vi.stubEnv("VERCEL", "1");
  const { bundles, request } = await app(kind, { order: "adapter-first", setup: slowRows });
  await (await request("/preview")).text();
  expect(bundles).toHaveLength(1);
});

it.each(kinds)("hands the %s capture to waitUntil", async kind => {
  vi.stubEnv("VERCEL", "1");
  const tasks: Promise<unknown>[] = [];
  const { bundles, request } = await app(kind, {
    order: "adapter-first", setup: slowRows, http: { waitUntil: task => tasks.push(task) },
  });
  await (await request("/preview")).text();
  expect(bundles).toHaveLength(0);
  expect(tasks).toHaveLength(1);
  await tasks[0];
  expect(bundles).toHaveLength(1);
});

it("makes Next and Sentry wait only on serverless or with waitUntil", async () => {
  const onBundle = vi.fn();
  const bugfork = sdk({ onBundle });
  slowRows(bugfork);
  const request = { method: "GET", path: "/stats", headers: {} };
  const send = beforeSend(bugfork, () => ctx);
  await next(bugfork)(failure(), request);
  await send({ event_id: "e1" }, { originalException: failure() });
  expect(onBundle).not.toHaveBeenCalled();
  await bugfork.flush();
  const tasks: Promise<unknown>[] = [];
  await next(bugfork, { waitUntil: task => tasks.push(task) })(failure(), request);
  expect(tasks).toHaveLength(1);
  vi.stubEnv("AWS_LAMBDA_FUNCTION_NAME", "fn");
  await next(bugfork)(failure(), request);
  expect(onBundle).toHaveBeenCalledTimes(4);
  await send({ event_id: "e2" }, { originalException: failure() });
  expect(onBundle).toHaveBeenCalledTimes(5);
});

it("answers in Hono while the request body is still arriving, and gives up after the limit", async () => {
  const onBundle = vi.fn();
  const onError = vi.fn();
  const bugfork = sdk({ onBundle, onError, providerTimeoutMs: 200 });
  const hooks = hono(bugfork);
  const server = new Hono();
  server.use("*", hooks.middleware).onError(hooks.onError);
  server.post("/upload", () => { throw failure(); });
  const response = await server.request(new Request("http://localhost/upload", {
    method: "POST", headers: { "content-type": "application/json" },
    body: new ReadableStream({ start: stream => stream.enqueue(new TextEncoder().encode("{")) }),
    duplex: "half",
  } as RequestInit));
  expect(response.status).toBe(500);
  expect(onError).not.toHaveBeenCalled();
  await bugfork.flush();
  expect(String(onError.mock.calls[0]![0])).toContain("Reading the request body timed out");
  expect(onBundle).not.toHaveBeenCalled();
});

it("fixes the request, error and trail at the moment of failure", async () => {
  const bugfork = sdk({ policy: { keep: ["body.plan", "error.message"] } });
  bugfork.state("slow", () => new Promise(done => setTimeout(done, 20, {})));
  const trigger = { ...record(), body: { plan: "before" } };
  const error = Object.assign(failure(), { message: "before" });
  bugfork.recordRequest("t1", record("/earlier"));
  const capture = bugfork.start(error, { sessionKey: "t1", trigger })!;
  trigger.body.plan = "after";
  trigger.path = "/after";
  error.message = "after";
  error.name = "After";
  bugfork.recordRequest("t1", record("/later"));
  const bundle = (await capture.done)!;
  expect(bundle.id).toBe(capture.id);
  expect(bundle.trigger).toMatchObject({ path: "/api/invoice/preview", body: { plan: "before" } });
  expect(bundle.error).toMatchObject({ name: "InvoiceTotalNegativeError", message: "before" });
  expect(bundle.trail.map(r => r.path)).toEqual(["/earlier"]);
  expect(verify(bundle, options.ingestSecret)).toBe(true);
});

it("combines tables in registration order and hands providers the raw trigger", async () => {
  const bugfork = sdk();
  const seen: CaptureContext[] = [];
  bugfork.state("first", ctx => {
    seen.push(ctx);
    return new Promise(done => setTimeout(done, 30, { rows: [{ n: 1 }] }));
  });
  bugfork.state("second", () => ({ rows: [{ n: 2 }] }));
  const bundle = await bugfork.capture(failure(), { ...ctx, trigger: Promise.resolve(record("/raw")) });
  expect(bundle.state.tables.rows).toEqual([{ n: 1 }, { n: 2 }]);
  expect(seen[0]!.trigger).toEqual(record("/raw"));
});

it("makes one bundle for an exception on nested OTel spans, and flush waits", async () => {
  const onBundle = vi.fn();
  const bugfork = sdk({ onBundle });
  slowRows(bugfork);
  const processor = new BugforkSpanProcessor(bugfork);
  const [root, inner] = [exceptionSpan(), exceptionSpan()];
  processor.onStart(root); // Before the middleware: no request yet.
  const scope = { context: () => ctx };
  bugfork.withRequest(scope, () => {
    processor.onStart(inner);
    processor.onEnd(exceptionSpan());
    processor.onEnd(root);
  });
  processor.onEnd(inner); // The async context is gone, the span remembers it.
  expect(onBundle).not.toHaveBeenCalled();
  await processor.forceFlush();
  expect(onBundle).toHaveBeenCalledTimes(1);
  expect(onBundle.mock.calls[0]![0].trace).toEqual({ source: "otel", id: "a".repeat(32) });
});

it("lets Sentry and PostHog inside Lambda use the invocation's request, and waits for them", async () => {
  const onBundle = vi.fn();
  const bugfork = sdk({ onBundle });
  slowRows(bugfork);
  const client = { captureException: vi.fn() };
  const handle = lambda(bugfork, async () => {
    wrapCaptureException(bugfork, client)(failure());
    await beforeSend(bugfork)({ event_id: "e1" }, { originalException: failure() });
    return "handled";
  }, () => ctx);
  expect(await handle({}, { awsRequestId: "invoke1" })).toBe("handled");
  expect(onBundle).toHaveBeenCalledTimes(1);
  expect(client.captureException).toHaveBeenCalledOnce();
});

it("frees the capture slot when onBundle never returns", async () => {
  const onError = vi.fn();
  const bugfork = sdk({ onError, maxConcurrent: 1, providerTimeoutMs: 50, onBundle: () => new Promise(() => {}) });
  expect(await bugfork.start(failure(), ctx)!.done).toBeDefined();
  expect(String(onError.mock.calls[0]![0])).toContain("onBundle timed out");
  expect(bugfork.start(failure(), ctx)).toBeDefined();
});
