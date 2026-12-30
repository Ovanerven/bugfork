import type { Db } from "./db.ts";
import { replaceAllRows } from "./tables.ts";

const DAY = 86_400_000;

/** Synthetic data only. Billing periods are relative to today: 12 days used, 18 remaining. */
export async function seed(db: Db): Promise<void> {
  const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
  const tenant = (id: string, name: string, currency: string, owner: string, domain: string) => ({
    id, name, currency, owner_name: owner, billing_email: `billing@${domain}.example.com`,
  });
  const tenants = [
    tenant("ten_kobe", "Kobe Coffee", "JPY", "Haruka Mori", "kobe-coffee"),
    tenant("ten_alpine", "Alpine Studio", "EUR", "Jonas Weber", "alpine-studio"),
    tenant("ten_harbor", "Harbor Logistics", "USD", "Dana Brooks", "harbor-logistics"),
    tenant("ten_lumen", "Lumen Labs", "EUR", "Sofia Ricci", "lumen-labs"),
    tenant("ten_juniper", "Juniper Health Foods", "USD", "Marcus Lee", "juniper-foods"),
    tenant("ten_tulip", "Tulip & Co", "EUR", "Noor de Vries", "tulip-co"),
  ];
  const planOf: Record<string, string> = {
    ten_kobe: "pro", ten_alpine: "pro", ten_harbor: "pro",
    ten_lumen: "scale", ten_juniper: "starter", ten_tulip: "starter",
  };
  const prices = {
    starter: { name: "Starter", EUR: 29, USD: 32, JPY: 4500 },
    pro: { name: "Pro", EUR: 49, USD: 55, JPY: 8000 },
    scale: { name: "Scale", EUR: 99, USD: 109, JPY: 16000 },
  };
  const plans = Object.entries(prices).flatMap(([id, plan]) =>
    (["EUR", "USD", "JPY"] as const).map((currency) => ({ id, currency, title: plan.name, unit_price: plan[currency] })),
  );
  await replaceAllRows(db, {
    tenants,
    plans,
    subscriptions: tenants.map((t) => ({
      tenant_id: t.id, plan_id: planOf[t.id], period_start: day(-12), period_end: day(18),
    })),
    coupons: [
      { tenant_id: "ten_kobe", percent_off: 15 },
      { tenant_id: "ten_tulip", percent_off: 10 },
    ],
    invoices: [
      { id: "inv_1001", tenant_id: "ten_kobe", issued_on: day(-12), total_minor: 6800, currency: "JPY" },
      { id: "inv_1002", tenant_id: "ten_alpine", issued_on: day(-12), total_minor: 4900, currency: "EUR" },
      { id: "inv_1003", tenant_id: "ten_harbor", issued_on: day(-12), total_minor: 5500, currency: "USD" },
    ],
  });
}
