/**
 * BUGFORK INTEGRATION POINT (production mode only).
 *
 * Wires @bugfork/sdk into the app: request trail, state providers and redaction policy.
 * Enabled when BUGFORK_ENDPOINT (send bundles to the service) and/or BUGFORK_DIR
 * (write bundles to disk) is set.
 */
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createBugfork, type BundleV1, type Bugfork, type BugforkOptions } from "@bugfork/sdk";
import { hono } from "@bugfork/sdk/hono";
import { SUBSCRIPTION_COLUMNS, type Subscription } from "./billing/subscriptions.ts";
import type { Db } from "./db.ts";
import { APP_ROOT, appCommit } from "./root.ts";

export const TENANT_HEADER = "x-tenant-id";

const KEEP = [
  "tenants.currency",
  "plans.id", "plans.currency", "plans.title", "plans.unit_price",
  "subscriptions.tenant_id", "subscriptions.plan_id", "subscriptions.previous_plan_id",
  "subscriptions.period_start", "subscriptions.period_end", "subscriptions.changed_at",
  "coupons.tenant_id", "coupons.percent_off",
  "headers.x-tenant-id", "headers.content-type",
  "body.plan",
  "error.message",
];

export type BugforkSettings = Pick<BugforkOptions, "endpoint" | "ingestSecret" | "hmacKey" | "onBundle" | "sample">;

export function bugforkSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): BugforkSettings | undefined {
  const { BUGFORK_ENDPOINT: endpoint, BUGFORK_DIR: dir } = env;
  if (!endpoint && !dir) return undefined;
  const { BUGFORK_INGEST_SECRET: ingestSecret, BUGFORK_HMAC_KEY: hmacKey } = env;
  if (endpoint && (!ingestSecret || !hmacKey)) {
    throw new Error("BUGFORK_ENDPOINT requires BUGFORK_INGEST_SECRET and BUGFORK_HMAC_KEY");
  }
  return {
    endpoint: endpoint ?? "",
    sample: endpoint ? 1 : 0,
    ingestSecret: ingestSecret || randomBytes(32).toString("hex"),
    hmacKey: hmacKey || randomBytes(32).toString("hex"),
    onBundle: dir
      ? async (bundle: BundleV1) => {
          await mkdir(dir, { recursive: true });
          await writeFile(join(dir, `${bundle.id}.json`), JSON.stringify(bundle, null, 2));
        }
      : undefined,
  };
}

export function installBugfork(db: Db, settings: BugforkSettings) {
  const sdk = createBugfork({
    ...settings,
    app: { name: "ledgerly", commit: appCommit(), runtime: "node22" },
    appRoot: APP_ROOT,
    policy: { keep: KEEP },
    onError: (error) => console.error("[bugfork]", error),
  });

  // The bundle state has to be what it was BEFORE the trail ran, because replay runs the
  // trail again. So remember which of the last 20 requests per tenant changed the plan.
  const planChanges = new Map<string, boolean[]>();
  const bugfork: Bugfork = {
    ...sdk,
    recordRequest(sessionKey, request) {
      const history = planChanges.get(sessionKey) ?? [];
      history.push(request.method === "POST" && request.path === "/api/subscription/plan" && request.status === 200);
      planChanges.set(sessionKey, history.slice(-20));
      sdk.recordRequest(sessionKey, request);
    },
  };

  bugfork.state("billing", async ({ sessionKey: tenantId }) => {
    // The provider runs after the response. Read the count and ask for the change log before any
    // await, so a later plan change does not move which changes get undone. With a pool, a change
    // that commits between the failure and this query can still be counted.
    const changes = planChanges.get(tenantId)?.filter(Boolean).length ?? 0;
    const subscriptions = subscriptionBefore(db, tenantId, changes);
    subscriptions.catch(() => {});
    const rows = async (sql: string, params: unknown[] = [tenantId]) => (await db.query(sql, params)).rows;
    const tenants = await rows("SELECT * FROM tenants WHERE id = $1");
    const currency = (tenants[0] as { currency?: string } | undefined)?.currency;
    return {
      tenants,
      plans: await rows("SELECT * FROM plans WHERE currency = $1 ORDER BY unit_price", [currency]),
      subscriptions: (await subscriptions) as unknown as Record<string, unknown>[],
      coupons: await rows("SELECT * FROM coupons WHERE tenant_id = $1"),
    };
  });

  return hono(bugfork, {
    sessionKey: (c) => c.req.header(TENANT_HEADER) ?? "",
    subjectIds: (c) => [c.req.header(TENANT_HEADER) ?? "anonymous"],
    onError: (error, c, capture) => c.json({ error: error.name, capsuleId: capture?.id }, 500),
  });
}

/** The tenant's subscription as it was before its last `changes` plan changes. */
async function subscriptionBefore(db: Db, tenantId: string, changes: number): Promise<Subscription[]> {
  // The log goes first: it is the query that a later plan change would shift.
  const log = changes
    ? db.query<{ from_plan_id: string; prior_previous_plan_id: string | null; prior_changed_at: string | null }>(
        `SELECT from_plan_id, prior_previous_plan_id, prior_changed_at::text AS prior_changed_at
           FROM plan_changes WHERE tenant_id = $1 ORDER BY seq DESC LIMIT $2`,
        [tenantId, changes],
      )
    : undefined;
  const current = db.query<Subscription>(
    `SELECT ${SUBSCRIPTION_COLUMNS} FROM subscriptions WHERE tenant_id = $1`,
    [tenantId],
  );
  const [history, { rows }] = await Promise.all([log, current]);
  const oldest = history?.rows.at(-1);
  if (!oldest || !rows[0]) return rows;
  return [{
    ...rows[0],
    plan_id: oldest.from_plan_id,
    previous_plan_id: oldest.prior_previous_plan_id,
    changed_at: oldest.prior_changed_at,
  }];
}
