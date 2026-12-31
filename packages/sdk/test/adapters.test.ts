import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { verify, type BundleV1 } from "@bugfork/sdk";
import { hono } from "@bugfork/sdk/hono";
import { beforeSend } from "@bugfork/sdk/sentry";
import { wrapCaptureException } from "@bugfork/sdk/posthog";
import { withBugfork as worker } from "@bugfork/sdk/cloudflare";
import { withBugfork as lambda } from "@bugfork/sdk/lambda";
import { BugforkSpanProcessor } from "@bugfork/sdk/otel";
import { createDemo } from "../examples/express-basic.ts";
import { ctx, failure, options, sdk } from "./fixture.ts";

it("Hono records the Ledgerly sequence, leaves JSON readable and excludes failed requests", async () => {
  const app = new Hono();
  const bundles: BundleV1[] = [];
  const bugfork = sdk({ policy: { keep: ["body.plan", "headers.x-tenant-id"] }, onBundle: b => bundles.push(b) });
  const hooks = hono(bugfork, {
    sessionKey: c => c.req.header("x-tenant-id")!,
    subjectIds: c => [c.req.header("x-tenant-id")!],
  });
  app.use("*", hooks.middleware);
  app.onError(hooks.onError);
  let warm = false;
  let changed = false;
  app.get("/api/invoice/preview", c => {
    if (warm && changed) throw failure();
    warm = true;
    return c.json({ ok: true });
  });
  app.post("/api/subscription/plan", async c => {
    changed = (await c.req.json()).plan === "starter";
    return c.body(null, 204);
  });
  const headers = { "x-tenant-id": "t1", "content-type": "application/json", cookie: "secret-data" };
  const path = "/api/invoice/preview";
  await app.request(path, { headers: { "x-tenant-id": "other" } });
  await app.request(path, { headers });
  await app.request("/api/subscription/plan", {
    method: "POST", headers, body: JSON.stringify({ plan: "starter", token: "secret-data" }),
  });
  const response = await app.request(path, { headers });
  expect(response.status).toBe(500);
  const { capsuleId } = await response.json() as { capsuleId: string };
  await app.request(path, { headers });
  await bugfork.flush();
  expect(capsuleId).toBe(bundles[0]!.id);
  expect(bundles).toHaveLength(2);
  for (const bundle of bundles) {
    expect(bundle.trail).toHaveLength(2);
    expect(bundle.trail).toMatchObject([
      { method: "GET", path, status: 200 }, { method: "POST", body: { plan: "starter" }, status: 204 },
    ]);
    expect(bundle.trigger.headers).toEqual({ "x-tenant-id": "t1" });
    expect(bundle.trigger).not.toHaveProperty("status");
    expect(bundle.subjects).toHaveLength(1);
    expect(JSON.stringify(bundle)).not.toContain("secret-data");
  }
});

it("Express demo handles real Express middleware without a listener and emits a signed bundle", async () => {
  const bundles: BundleV1[] = [];
  const app = createDemo({ ...options, sample: 0, onBundle: bundle => bundles.push(bundle) });
  async function send(method: string, url: string) {
    const req = new IncomingMessage(new Socket());
    req.method = method;
    req.url = url;
    req.headers = { cookie: "secret-data" };
    const res = new ServerResponse(req);
    return new Promise<number>((resolve, reject) => {
      res.end = () => {
        res.emit("finish");
        resolve(res.statusCode);
        return res;
      };
      app(req, res);
      res.on("error", reject);
    });
  }
  expect(await send("POST", "/api/subscription/plan")).toBe(204);
  expect(await send("GET", "/api/invoice/preview")).toBe(500);
  await vi.waitFor(() => expect(bundles).toHaveLength(1));
  const bundle = bundles[0]!;
  expect(verify(bundle, options.ingestSecret)).toBe(true);
  expect(bundle.error.name).toBe("InvoiceTotalNegativeError");
  expect(bundle.trail).toMatchObject([{ path: "/api/subscription/plan", status: 204 }]);
  expect(bundle.state.tables.tenants![0]).toMatchObject({ id: "ten_kobe", currency: "JPY" });
  expect(JSON.stringify(bundle)).not.toMatch(/secret-data|billing@example/);
});

it("Sentry preserves tags and associates the captured ID and trace", async () => {
  const onBundle = vi.fn();
  const bugfork = sdk({ onBundle });
  const send = beforeSend(bugfork, () => ctx);
  const event = await send({ event_id: "event1", tags: { initial: true } }, { originalException: failure() });
  await bugfork.flush();
  const bundle: BundleV1 = onBundle.mock.calls[0]![0];
  expect(event.tags).toEqual({ initial: true, capsule_id: bundle.id });
  expect(bundle.trace).toEqual({ source: "sentry", id: "event1" });
  await send({ event_id: "message" }, {});
  expect(onBundle).toHaveBeenCalledTimes(1);
});

it("PostHog preserves receiver, arguments and return value", async () => {
  const onBundle = vi.fn();
  const client = {
    id: "client",
    captureException: vi.fn(function (this: { id: string }, _error: unknown, _id: string) { return this.id; }),
  };
  const capture = wrapCaptureException(sdk({ onBundle }), client, () => ctx);
  const error = failure();
  expect(capture(error, "synthetic-user")).toBe("client");
  expect(client.captureException).toHaveBeenCalledWith(error, "synthetic-user");
  await vi.waitFor(() => expect(onBundle).toHaveBeenCalledWith(expect.objectContaining({ trace: { source: "posthog" } })));
});

it("Workers schedule capture with waitUntil and preserve the original error", async () => {
  const tasks: Promise<unknown>[] = [];
  const execution = { waitUntil(task: Promise<unknown>) { tasks.push(task); } };
  const error = failure();
  const onBundle = vi.fn();
  const handle = worker(sdk({ onBundle }), async req => {
    if (req.method === "POST") throw error;
    return new Response("ok");
  }, { sessionKey: () => "t1" });
  await handle(new Request("https://example.invalid/before"), {}, execution);
  await Promise.all(tasks);
  await expect(handle(new Request("https://example.invalid/error", { method: "POST", headers: { "cf-ray": "ray1" } }),
    {}, execution)).rejects.toBe(error);
  expect(tasks).toHaveLength(2);
  await Promise.all(tasks);
  const bundle: BundleV1 = onBundle.mock.calls[0]![0];
  expect(bundle.trace).toEqual({ source: "cloudflare", id: "ray1" });
  expect(bundle.trail[0]?.path).toBe("/before");
});

it("Lambda waits for the bundle and preserves the invocation error", async () => {
  const onBundle = vi.fn();
  const error = failure();
  const handle = lambda(sdk({ onBundle }), async () => { throw error; }, () => ctx);
  await expect(handle({}, { awsRequestId: "invoke1" })).rejects.toBe(error);
  expect(onBundle.mock.calls[0]![0].trace).toEqual({ source: "lambda", id: "invoke1" });
});

it("OTel captures only exception spans and flushes before shutdown", async () => {
  const onBundle = vi.fn();
  const processor = new BugforkSpanProcessor(sdk({ onBundle }), () => ctx);
  const span = { spanContext: () => ({ traceId: "trace1" }), events: [{ name: "exception", attributes: {
    "exception.type": failure().name, "exception.message": "negative", "exception.stacktrace": failure().stack,
  } }] };
  processor.onEnd({ ...span, events: [{ name: "other" }] });
  processor.onEnd(span);
  await processor.shutdown();
  processor.onEnd(span);
  expect(onBundle).toHaveBeenCalledTimes(1);
  expect(onBundle.mock.calls[0]![0]).toMatchObject({
    trace: { source: "otel", id: "trace1" }, error: { name: failure().name },
  });
});
