import type { Db } from "../db.ts";
import type { Mailer } from "../mailer.ts";
import { getPlanPrice } from "./plans.ts";

export interface Tenant {
  id: string;
  name: string | null;
  currency: string;
  billing_email: string | null;
  owner_name: string | null;
}

export interface Subscription {
  tenant_id: string;
  plan_id: string;
  period_start: string;
  period_end: string;
  previous_plan_id: string | null;
  changed_at: string | null;
}

export class NotFoundError extends Error {
  override name = "NotFoundError";
}

export class UnknownPlanError extends Error {
  override name = "UnknownPlanError";
}

export const SUBSCRIPTION_COLUMNS =
  "tenant_id, plan_id, period_start::text AS period_start, period_end::text AS period_end, " +
  "previous_plan_id, changed_at::text AS changed_at";

export async function getTenant(db: Db, tenantId: string): Promise<Tenant> {
  const { rows } = await db.query<Tenant>("SELECT * FROM tenants WHERE id = $1", [tenantId]);
  if (!rows[0]) throw new NotFoundError("Unknown tenant");
  return rows[0];
}

export async function getSubscription(db: Db, tenantId: string): Promise<Subscription> {
  const { rows } = await db.query<Subscription>(
    `SELECT ${SUBSCRIPTION_COLUMNS} FROM subscriptions WHERE tenant_id = $1`,
    [tenantId],
  );
  if (!rows[0]) throw new NotFoundError("No subscription");
  return rows[0];
}

export async function changePlan(db: Db, mailer: Mailer, tenantId: string, planId: string): Promise<Subscription> {
  const tenant = await getTenant(db, tenantId);
  if (!(await getPlanPrice(db, planId, tenant.currency))) throw new UnknownPlanError("Unknown plan");

  await db.transaction(async (tx) => {
    const sub = await getSubscription(tx, tenantId);
    await tx.query(
      `INSERT INTO plan_changes (tenant_id, from_plan_id, to_plan_id, prior_previous_plan_id, prior_changed_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, sub.plan_id, planId, sub.previous_plan_id, sub.changed_at],
    );
    if (sub.plan_id === planId) return;
    await tx.query(
      `UPDATE subscriptions
          SET plan_id = $2, previous_plan_id = COALESCE(previous_plan_id, plan_id), changed_at = $3
        WHERE tenant_id = $1`,
      [tenantId, planId, new Date(Date.now()).toISOString().slice(0, 10)],
    );
  });

  if (tenant.billing_email) {
    await mailer.send({ to: tenant.billing_email, subject: `Your Ledgerly plan is now ${planId}` });
  }
  return getSubscription(db, tenantId);
}
