import { afterEach, describe, expect, it, vi } from "vitest";
import { REPLAY, type BundleV1 } from "@bugfork/contract";
import { fingerprint, verify } from "@bugfork/sdk";
import type { Hono } from "hono";
import { createApp } from "../src/app.ts";
import { InvoiceTotalNegativeError } from "../src/billing/errors.ts";
import { previewInvoice } from "../src/billing/invoice.ts";
import { PriceCache } from "../src/billing/priceCache.ts";
import { pgliteDb, type Db } from "../src/db.ts";
import { migrate } from "../src/migrate.ts";
import { APP_ROOT } from "../src/root.ts";
import { seed } from "../src/seed.ts";

// scripts/verify-fix.sh runs this file against a patched copy with EXPECT_FIXED=1.
const fixed = process.env.EXPECT_FIXED === "1";

vi.spyOn(console, "log").mockImplementation(() => {});
vi.spyOn(console, "error").mockImplementation(() => {});

const open: Db[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((db) => db.close()));
});

async function freshDb({ seeded = true } = {}): Promise<Db> {
  const db = await pgliteDb();
  open.push(db);
  await migrate(db);
  if (seeded) await seed(db);
  return db;
}

const preview = (app: Hono, tenant: string) =>
  app.request("/api/invoice/preview", { headers: { "x-tenant-id": tenant } });
const change = (app: Hono, tenant: string, plan: string) =>
  app.request("/api/subscription/plan", {
    method: "POST",
    headers: { "x-tenant-id": tenant, "content-type": "application/json" },
    body: JSON.stringify({ plan }),
  });
const sequence = async (app: Hono, tenant: string) => {
  expect((await preview(app, tenant)).status).toBe(200);
  expect((await change(app, tenant, "starter")).status).toBe(200);
  return preview(app, tenant);
};
const json = async (res: Response) => (await res.json()) as any;

describe("the Kobe Coffee bug", () => {
  it(fixed ? "bills the prorated JPY total" : "crashes after preview, downgrade, preview", async () => {
    const db = await freshDb();
    const res = await sequence(createApp({ db }), "ten_kobe");
    if (fixed) {
      expect(res.status).toBe(200);
      expect(await json(res)).toMatchObject({
        total: 5015,
        lines: [{ amount: 8000 }, { amount: -2100 }, { amount: -885 }],
      });
    } else {
      expect(res.status).toBe(500);
      expect(await json(res)).toEqual({ error: "InvoiceTotalNegativeError" });
    }
  });

  it.runIf(!fixed)("throws InvoiceTotalNegativeError from prorate", async () => {
    const db = await freshDb();
    const prices = new PriceCache();
    await previewInvoice(db, prices, "ten_kobe");
    await db.query("UPDATE subscriptions SET plan_id = 'starter' WHERE tenant_id = 'ten_kobe'");
    const error = await previewInvoice(db, prices, "ten_kobe").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvoiceTotalNegativeError);
    expect((error as Error).message).toBe("Invoice total is negative: -202000 JPY");
    expect((error as Error).stack?.split("\n")[1]).toMatch(/at prorate .*src\/billing\/proration\.ts/);
  });

  it("does not crash in a fresh process on the post-downgrade database", async () => {
    const db = await freshDb();
    await sequence(createApp({ db }), "ten_kobe");
    const res = await preview(createApp({ db }), "ten_kobe");
    expect(res.status).toBe(200);
    expect((await json(res)).total).toBe(fixed ? 5015 : 3825);
  });

  it.each([["ten_alpine", 3700], ["ten_harbor", 4120]])("does not crash for %s", async (tenant, total) => {
    const db = await freshDb();
    const res = await sequence(createApp({ db }), tenant);
    expect(res.status).toBe(200);
    expect((await json(res)).total).toBe(total);
  });
});

describe("capture and replay", () => {
  async function capture(afterwards?: (app: Hono) => Promise<unknown>): Promise<BundleV1> {
    const bundles: BundleV1[] = [];
    const app = createApp({
      db: await freshDb(),
      bugfork: {
        endpoint: "", sample: 0, ingestSecret: "test-ingest", hmacKey: "test-hmac",
        onBundle: (bundle) => bundles.push(bundle),
      },
    });
    const res = await sequence(app, "ten_kobe");
    const body = await json(res);
    await afterwards?.(app);
    await vi.waitFor(() => expect(bundles).toHaveLength(1));
    expect(body).toEqual({ error: "InvoiceTotalNegativeError", capsuleId: bundles[0]!.id });
    return bundles[0]!;
  }

  async function replayApp() {
    return createApp({ db: await freshDb({ seeded: false }), replay: { token: "tok" } });
  }

  const seedState = (app: Hono, state: unknown, token = "tok") =>
    app.request(REPLAY.seedPath, {
      method: "POST",
      headers: { [REPLAY.tokenHeader]: token, "content-type": "application/json" },
      body: JSON.stringify(state),
    });

  it.runIf(!fixed)("reproduces the same fingerprint from the captured bundle", async () => {
    const bundle = await capture();
    expect(verify(bundle, "test-ingest")).toBe(true);
    const expected = new InvoiceTotalNegativeError();
    expected.stack = `InvoiceTotalNegativeError\n    at prorate (${APP_ROOT}/src/billing/proration.ts:1:1)`;
    expect(bundle.error.fingerprint).toBe(fingerprint(expected, APP_ROOT));

    const { tables } = bundle.state;
    expect(tables.subscriptions![0]).toMatchObject({ plan_id: "pro", previous_plan_id: null });
    expect(tables.tenants![0]).toMatchObject({ id: "ten_kobe", currency: "JPY" });
    expect(JSON.stringify(bundle)).not.toMatch(/Kobe Coffee|Haruka|kobe-coffee/);
    expect(bundle.trail.map((r) => r.method)).toEqual(["GET", "POST"]);
    expect(bundle.trail[1]!.body).toEqual({ plan: "starter" });

    const app = await replayApp();
    expect((await seedState(app, bundle.state)).status).toBe(200);
    for (let round = 0; round < 2; round++) {
      let res!: Response;
      for (const request of [...bundle.trail, bundle.trigger]) {
        res = await app.request(request.path, {
          method: request.method,
          headers: request.headers,
          body: request.method === "POST" ? JSON.stringify(request.body) : undefined,
        });
      }
      expect(res.status).toBe(500);
      expect(res.headers.get(REPLAY.fingerprintHeader)).toBe(bundle.error.fingerprint);
      // Re-seeding resets both the database and process memory.
      expect((await seedState(app, bundle.state)).status).toBe(200);
    }
  });

  it.runIf(!fixed)("keeps a plan change made right after the failure out of the bundle", async () => {
    const bundle = await capture(async (app) => expect((await change(app, "ten_kobe", "pro")).status).toBe(200));
    expect(bundle.state.tables.subscriptions![0]).toMatchObject({ plan_id: "pro", previous_plan_id: null });
    expect(bundle.trail.map((r) => r.method)).toEqual(["GET", "POST"]);
  });

  it("guards the seed route and hides replay routes in production", async () => {
    const app = await replayApp();
    expect((await seedState(app, { tables: {} }, "wrong")).status).toBe(403);
    expect((await seedState(app, { tables: { nope: [] } })).status).toBe(400);
    expect(await json(await app.request(REPLAY.healthPath))).toMatchObject({ ok: true });

    const production = createApp({ db: await freshDb() });
    expect((await production.request(REPLAY.healthPath)).status).toBe(404);
    expect((await seedState(production, { tables: {} })).status).toBe(404);
  });
});
