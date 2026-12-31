import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import type { CapsuleRecord } from "@bugfork/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { message, notify, signature, webhookFrom, type Webhook } from "../src/notify.ts";
import { fixture, harness, signed } from "./harness.ts";

const closers: (() => void)[] = [];
afterEach(() => {
  closers.splice(0).forEach((close) => close());
  vi.restoreAllMocks();
});

/** Answers with the given statuses in turn, then 200; "hang" never answers. */
async function receiver(...statuses: (number | "hang")[]) {
  const got: { headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    got.push({ headers: request.headers, body });
    const status = statuses.shift() ?? 200;
    if (status !== "hang") response.writeHead(status, status === 302 ? { location: "/elsewhere" } : {}).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => (server.closeAllConnections(), server.close()));
  return { got, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks/T0/secretpart` };
}

const record = (change: Partial<CapsuleRecord> = {}): CapsuleRecord => ({
  id: fixture().id,
  status: "captured",
  bundle: fixture(),
  timeline: [],
  forks: [],
  expiresAt: "2027-01-07T00:00:00.000Z",
  ...change,
});
const needs = (verdict: "environment" | "history" | "not-isolated", dev?: { reproduced: boolean; status: number }) =>
  ({ verdict, controls: dev ? [{ name: "dev-environment" as const, ms: 1, ...dev }] : [] });
const fast = { waitsMs: [1, 1], timeoutMs: 5_000 };

describe("webhookFrom", () => {
  it("is off without a URL and refuses a bad one without repeating it", () => {
    expect(webhookFrom({})).toBeUndefined();
    for (const url of ["not a url", "ftp://h/x", "https://user:pw@hooks.example/T0/secretpart"]) {
      expect(() => webhookFrom({ BUGFORK_WEBHOOK_URL: url })).toThrow(/^BUGFORK_WEBHOOK_URL must be an http or https URL without credentials$/);
    }
    expect(webhookFrom({ BUGFORK_WEBHOOK_URL: "https://h.example/x", BUGFORK_WEBHOOK_SECRET: "s", BUGFORK_CONSOLE_URL: "http://console:5173/" }))
      .toEqual({ url: "https://h.example/x", secret: "s", consoleUrl: "http://console:5173" });
  });
});

describe("message", () => {
  const hook: Webhook = { url: "http://h", consoleUrl: "http://console" };
  const text = (change: Partial<CapsuleRecord>) => message({ url: "http://h" }, record(change)).text;
  const ready = "ledgerly: InvoiceTotalNegativeError is ready to fork.";

  it("says only what the control runs showed", () => {
    expect(text({ needs: needs("environment", { reproduced: false, status: 200 }) })).toBe(`${ready} It fails in production's environment and works in yours.`);
    for (const dev of [undefined, { reproduced: true, status: 500 }, { reproduced: false, status: 500 }]) {
      expect(text({ needs: needs("environment", dev) })).toBe(`${ready} It fails in production's environment.`);
    }
    expect(text({ needs: needs("history") })).toBe(`${ready} It needs the earlier requests.`);
    expect(text({ needs: needs("not-isolated") })).toBe(ready);
    expect(text({})).toBe(ready);
  });

  it("counts repeats, links the console and cannot be made to mention or link", () => {
    const occurrences = { count: 12, firstAt: "a", lastAt: "b" };
    const made = message(hook, record({ occurrences }));
    expect(made.text).toBe(`${ready} Seen 12 times. http://console/#${fixture().id}`);
    expect(made.metadata.event_payload).toEqual({ id: fixture().id, app: "ledgerly", error: "InvoiceTotalNegativeError", occurrences: 12, url: `http://console/#${fixture().id}` });
    const bundle = fixture();
    bundle.app.name = "<!channel>";
    bundle.error.name = "A\n<http://evil|click> & B";
    expect(message({ url: "http://h" }, record({ bundle })).text).toBe("&lt;!channel&gt;: A &lt;http://evil|click&gt; &amp; B is ready to fork.");
  });
});

describe("notify", () => {
  it("posts only the named values and signs them", async () => {
    const { got, url } = await receiver();
    const bundle = fixture();
    const marker = "LEAKMARKER";
    bundle.error.message = bundle.error.stack = marker;
    bundle.trigger = { ...bundle.trigger, path: `/${marker}`, headers: { x: marker }, body: { x: marker } };
    bundle.trail = [bundle.trigger];
    bundle.state = { tables: { t: [{ x: marker }] }, flags: { x: marker }, config: { x: marker } };
    bundle.subjects = [marker];
    bundle.app.commit = bundle.app.runtime = bundle.signature = marker;
    await notify({ url, secret: "s3cret" }, record({
      bundle,
      needs: needs("environment", { reproduced: false, status: 200 }),
      matched: { image: marker, services: [marker], cpus: 1, memoryMiB: 1, notes: [marker] },
      timeline: [{ step: "boot", startedAt: marker, ms: 1, ok: true, detail: marker }],
    }), fast);
    expect(got).toHaveLength(1);
    const { headers, body } = got[0]!;
    expect(body).not.toContain(marker);
    expect(Object.keys(JSON.parse(body))).toEqual(["text", "metadata"]);
    expect(JSON.parse(body).metadata).toEqual({ event_type: "capsule_captured", event_payload: { id: bundle.id, app: "ledgerly", error: "InvoiceTotalNegativeError", verdict: "environment" } });
    const timestamp = headers["x-bugfork-timestamp"] as string;
    expect(Math.abs(Number(timestamp) - Date.now() / 1000)).toBeLessThan(10);
    expect(headers["x-bugfork-signature"]).toBe(signature("s3cret", timestamp, body));
    expect(headers["x-bugfork-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  it("retries 5xx, 429 and timeouts, three tries in all", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const flaky = await receiver(503, 429);
    await notify({ url: flaky.url }, record(), fast);
    expect(flaky.got).toHaveLength(3);
    expect(flaky.got[0]!.headers["x-bugfork-signature"]).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    const dead = await receiver("hang", 500, 500, 500);
    await notify({ url: dead.url }, record(), fast);
    expect(dead.got).toHaveLength(3);
    expect(log.mock.calls).toEqual([[`capsule ${fixture().id}: webhook not delivered (HTTP 500)`]]);
  });

  it("does not retry another 4xx, follows no redirect and never logs the URL", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = await receiver(400);
    await notify({ url: refused.url }, record(), fast);
    expect(refused.got).toHaveLength(1);
    const moved = await receiver(302, 302, 302);
    await notify({ url: moved.url }, record(), fast);
    await notify({ url: "http://127.0.0.1:1/secretpart" }, record(), fast);
    const hung = await receiver("hang", "hang", "hang");
    await notify({ url: hung.url }, record(), { ...fast, timeoutMs: 100 });
    expect(log.mock.calls.map((c) => c[0].replace(/^.*\(/, ""))).toEqual(["HTTP 400)", "network error)", "network error)", "timeout)"]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secretpart");
  });
});

describe("the service", () => {
  it("tells once, after the control runs, with the verdict; a repeat tells nothing", async () => {
    const { got, url } = await receiver();
    const walked = new Set<string>();
    const h = await harness({
      env: { BUGFORK_WEBHOOK_URL: url },
      app: {
        request(request, machine) {
          if (request.role === "trail") walked.add(machine);
          return request.role === "trigger" && !walked.has(machine) ? { status: 200 } : undefined;
        },
      },
    });
    try {
      const { id } = await h.captured();
      expect(got.map((g) => JSON.parse(g.body).metadata.event_payload)).toMatchObject([{ id, verdict: "history", occurrences: 1 }]);
      expect((await h.ingest(signed((b) => (b.id = "cap_repeat")))).body.id).toBe(id);
      await h.service.drain();
      expect(h.service.show(id).occurrences!.count).toBe(2);
      expect(got).toHaveLength(1);
    } finally {
      await h.close();
    }
  });
});
