import type { Db } from "../db.ts";
import { toMinor } from "./money.ts";
import { getPlanPrice } from "./plans.ts";
import type { PriceCache } from "./priceCache.ts";
import { prorate, remainingFraction } from "./proration.ts";
import { getSubscription, getTenant } from "./subscriptions.ts";

export interface InvoiceLine {
  label: string;
  /** Minor units. */
  amount: number;
}

export interface InvoicePreview {
  tenantId: string;
  currency: string;
  plan: string;
  periodStart: string;
  periodEnd: string;
  lines: InvoiceLine[];
  /** Minor units. */
  total: number;
}

export async function previewInvoice(db: Db, prices: PriceCache, tenantId: string): Promise<InvoicePreview> {
  const tenant = await getTenant(db, tenantId);
  const sub = await getSubscription(db, tenantId);
  const { currency } = tenant;

  const billed = await prices.priceFor(db, tenantId, sub.plan_id, currency);
  const current = await getPlanPrice(db, sub.plan_id, currency);
  if (!current) throw new Error(`No ${currency} price for plan ${sub.plan_id}`);

  const lines: InvoiceLine[] = [{ label: `${billed.planName} plan`, amount: toMinor(billed.unitPrice, currency) }];
  if (billed.planId !== current.planId) {
    const period = { start: sub.period_start, end: sub.period_end };
    const changedOn = sub.changed_at ?? new Date(Date.now()).toISOString().slice(0, 10);
    lines.push({
      label: `Prorated change to ${current.planName}`,
      amount: prorate(billed, current, remainingFraction(period, changedOn)),
    });
  }

  const { rows } = await db.query<{ percent_off: number }>(
    "SELECT percent_off FROM coupons WHERE tenant_id = $1",
    [tenantId],
  );
  const percentOff = rows[0]?.percent_off ?? 0;
  if (percentOff) {
    const subtotal = lines.reduce((sum, line) => sum + line.amount, 0);
    lines.push({ label: `Coupon (${percentOff}% off)`, amount: -Math.round((subtotal * percentOff) / 100) });
  }

  return {
    tenantId,
    currency,
    plan: current.planId,
    periodStart: sub.period_start,
    periodEnd: sub.period_end,
    lines,
    total: lines.reduce((sum, line) => sum + line.amount, 0),
  };
}
