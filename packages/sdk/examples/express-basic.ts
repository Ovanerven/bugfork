import express, { type ErrorRequestHandler } from "express";
import { pathToFileURL } from "node:url";
import { createBugfork, type BugforkOptions } from "@bugfork/sdk";
import { express as instrument } from "@bugfork/sdk/express";

class InvoiceTotalNegativeError extends Error {
  override name = "InvoiceTotalNegativeError";
}

function assertNonNegative(total: number) {
  if (total < 0) throw new InvoiceTotalNegativeError("Negative invoice total");
}

export function createDemo(options: BugforkOptions) {
  const app = express();
  const bugfork = createBugfork({
    ...options,
    policy: { keep: ["tenants.currency", "body.plan", "headers.x-tenant-id"] },
  });
  const hooks = instrument(bugfork, {
    // The sample trusts a synthetic tenant. Real apps should read their authenticated principal.
    sessionKey: () => "ten_kobe",
    subjectIds: () => ["ten_kobe"],
  });
  bugfork.state("tenant", async ({ sessionKey }) => ({
    tenants: [{ id: sessionKey, name: "Kobe Coffee", email: "billing@example.com", currency: "JPY" }],
    subscriptions: [{ tenant_id: sessionKey, plan_id: "pro" }],
    coupons: [{ tenant_id: sessionKey, percent_off: 15 }],
  }));

  app.use(express.json(), hooks.middleware);
  app.post("/api/subscription/plan", (_req, res) => { res.sendStatus(204); });
  app.get("/api/invoice/preview", () => { assertNonNegative(-100); });
  app.use(hooks.errorMiddleware);
  const respond: ErrorRequestHandler = (_error, _req, res, _next) => {
    res.status(500).json({ capsuleId: res.locals.capsuleId });
  };
  app.use(respond);
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const endpoint = process.env.BUGFORK_ENDPOINT;
  if (endpoint && (!process.env.BUGFORK_INGEST_SECRET || !process.env.BUGFORK_HMAC_KEY)) {
    throw new Error("Set both BUGFORK_INGEST_SECRET and BUGFORK_HMAC_KEY to enable delivery");
  }
  createDemo({
    app: { name: "ledgerly", commit: "a1b2c3", runtime: "node22" },
    endpoint: endpoint ?? "https://ingest.invalid/",
    sample: endpoint ? 1 : 0,
    ingestSecret: process.env.BUGFORK_INGEST_SECRET ?? "synthetic-ingest",
    hmacKey: process.env.BUGFORK_HMAC_KEY ?? "synthetic-demo",
    onBundle: bundle => console.log(JSON.stringify(bundle, null, 2)),
    onError: console.error,
  }).listen(3000, "127.0.0.1");
}
