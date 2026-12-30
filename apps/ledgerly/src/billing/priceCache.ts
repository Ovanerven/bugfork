import type { Db } from "../db.ts";
import { getPlanPrice, type PlanPrice } from "./plans.ts";

/** Per-tenant price lookup, kept in process to spare a join on every preview. */
export class PriceCache {
  private readonly prices = new Map<string, PlanPrice>();

  async priceFor(db: Db, tenantId: string, planId: string, currency: string): Promise<PlanPrice> {
    const cached = this.prices.get(tenantId);
    if (cached) return cached;
    const price = await getPlanPrice(db, planId, currency);
    if (!price) throw new Error(`No ${currency} price for plan ${planId}`);
    this.prices.set(tenantId, price);
    return price;
  }

  clear(): void {
    this.prices.clear();
  }
}
