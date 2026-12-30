import { readFileSync } from "node:fs";
import { REPLAY } from "@capsule/contract";
import { fingerprint } from "@capsule/sdk";
import { Hono, type ErrorHandler } from "hono";
import { previewInvoice } from "./billing/invoice.ts";
import { PriceCache } from "./billing/priceCache.ts";
import { NotFoundError, UnknownPlanError, changePlan, getSubscription, getTenant } from "./billing/subscriptions.ts";
import { TENANT_HEADER, installCapsule, type CapsuleSettings } from "./capsule.ts";
import type { Db } from "./db.ts";
import { logMailer, recordingMailer, type Mailer } from "./mailer.ts";
import { replayRoutes } from "./replay.ts";
import { APP_ROOT, appCommit } from "./root.ts";

const page = readFileSync(new URL("./page.html", import.meta.url), "utf8");

export interface AppOptions {
  db: Db;
  /** Set to run in replay mode. */
  replay?: { token: string };
  /** Production capture. Ignored in replay mode. */
  capsule?: CapsuleSettings;
  mailer?: Mailer;
}

/**
 * Auth is deliberately trivial for the demo: the `x-tenant-id` header names the tenant
 * and is trusted as is. Do not copy this into a real application.
 */
export function createApp({ db, replay, capsule, mailer }: AppOptions): Hono {
  const app = new Hono();
  const prices = new PriceCache();
  const recorder = replay ? recordingMailer() : undefined;
  const outbound = recorder ?? mailer ?? logMailer;
  const capture = !replay && capsule ? installCapsule(db, capsule) : undefined;

  const onError: ErrorHandler = (error, c) => {
    if (error instanceof NotFoundError) return c.json({ error: error.message }, 404);
    if (error instanceof UnknownPlanError) return c.json({ error: error.message }, 400);
    console.error(error);
    if (capture) return capture.onError(error, c);
    if (replay) c.header(REPLAY.fingerprintHeader, fingerprint(error, APP_ROOT));
    return c.json({ error: error.name }, 500);
  };
  app.onError(onError);

  if (capture) app.use("/api/*", capture.middleware);

  const tenantId = (header: string | undefined) => {
    if (!header) throw new NotFoundError(`Missing ${TENANT_HEADER} header`);
    return header;
  };

  app.get("/", (c) => c.html(page));

  app.get("/api/tenant", async (c) => {
    const id = tenantId(c.req.header(TENANT_HEADER));
    const [tenant, subscription] = [await getTenant(db, id), await getSubscription(db, id)];
    return c.json({ tenant, subscription });
  });

  app.get("/api/invoice/preview", async (c) =>
    c.json(await previewInvoice(db, prices, tenantId(c.req.header(TENANT_HEADER)))),
  );

  app.post("/api/subscription/plan", async (c) => {
    const id = tenantId(c.req.header(TENANT_HEADER));
    const body = await c.req.json<{ plan?: unknown }>().catch(() => undefined);
    if (typeof body?.plan !== "string") return c.json({ error: "Body must be {\"plan\": string}" }, 400);
    return c.json({ subscription: await changePlan(db, outbound, id, body.plan) });
  });

  if (replay) {
    replayRoutes(app, { db, token: replay.token, commit: appCommit(), reset: () => prices.clear() });
  }

  return app;
}
