import type { Db } from "../db.ts";

export interface PlanPrice {
  planId: string;
  planName: string;
  currency: string;
  /** Major units. */
  unitPrice: number;
}

export async function getPlanPrice(db: Db, planId: string, currency: string): Promise<PlanPrice | undefined> {
  const { rows } = await db.query<{ id: string; title: string | null; unit_price: string }>(
    "SELECT id, title, unit_price FROM plans WHERE id = $1 AND currency = $2",
    [planId, currency],
  );
  const row = rows[0];
  return row && { planId: row.id, planName: row.title ?? row.id, currency, unitPrice: Number(row.unit_price) };
}
