import { createHash } from "node:crypto";
import type { CapsuleRecord, RequestRecord, TimelineStep } from "@bugfork/contract";

// The demo recognizes this specific two-line fix. It never evaluates edited JavaScript.
export const billingSource = `const priceCache = new Map();
const exponents = { JPY: 0, USD: 2, EUR: 2 };

export function changePlan(tenant, plan) {
  tenant.plan = plan;
}

export function preview(tenant, prices) {
  const price = prices[tenant.plan];
  const cached = priceCache.get(tenant.id) ?? price;
  priceCache.set(tenant.id, price);
  const factor = 100;
  const credit = Math.max(0, cached - price) * factor;
  const total = price * (1 - tenant.coupon / 100) - credit;
  assertNonNegative(total);
  return total;
}

function assertNonNegative(total) {
  if (total < 0) throw new InvoiceTotalNegativeError("Credit exceeds the invoice subtotal");
}

class InvoiceTotalNegativeError extends Error {}
`;

export function isFixed(content: string) {
  const fixed = billingSource
    .replace("tenant.plan = plan;", "tenant.plan = plan; priceCache.delete(tenant.id);")
    .replace("factor = 100", "factor = 10 ** exponents[tenant.currency]");
  const normalize = (s: string) => s.replace(/[\s;]/g, "");
  return normalize(content) === normalize(fixed);
}

export function demoCapsule(): CapsuleRecord {
  const base = Date.now() - 60_000;
  const at = (ms: number) => new Date(base + ms).toISOString();
  const id = "cap_01KDQ7X5ZB9H4E6J3KV2Y8APRC";
  const request = (ms: number, plan?: string): RequestRecord => ({
    method: plan ? "POST" : "GET",
    path: plan ? "/api/subscription/plan" : "/api/invoice/preview",
    at: at(ms), query: {}, headers: { "x-tenant-id": "t_kobe" }, body: plan ? { plan } : null,
  });
  const name = "InvoiceTotalNegativeError";
  const message = "Credit exceeds the invoice subtotal";
  const fingerprint = createHash("sha1").update(name + "|src/billing.js:assertNonNegative").digest("hex");
  let offset = 0;
  function step(step: TimelineStep["step"], ms: number, detail: string): TimelineStep {
    const startedAt = at(offset);
    offset += ms;
    return { step, ms, startedAt, detail, ok: true };
  }
  return {
    id, status: "captured", pointId: "pt_demo_7f3b1a", reproducedFingerprint: fingerprint,
    expiresAt: at(7 * 86400_000), forks: [],
    occurrences: { count: 3, firstAt: at(-5 * 3600_000), lastAt: at(-10) },
    matched: { image: "ledgerly:a1b2c3d", services: [], cpus: 2, memoryMiB: 4096 },
    needs: {
      verdict: "history",
      controls: [
        { name: "dev-environment", reproduced: true, status: 500, ms: 410 },
        { name: "no-history", reproduced: false, status: 200, ms: 96 },
      ],
    },
    timeline: [
      step("ingest", 14, "Redacted bundle received"),
      step("image", 1248, "ledgerly @ a1b2c3d"),
      step("boot", 327, "Outbound network disabled"),
      step("seed", 42, "Kobe Coffee · JPY · 15% coupon"),
      step("replay", 86, "3 requests · Pro → Starter · HTTP 500"),
      step("verify", 3, "InvoiceTotalNegativeError"),
      step("capture", 128, "pt_demo_7f3b1a"),
      step("control", 410, "Developer environment: HTTP 500, same error"),
      step("control", 96, "Without the earlier requests: HTTP 200"),
    ],
    bundle: {
      version: 1, id, createdAt: at(0),
      app: { name: "ledgerly", commit: "a1b2c3d", runtime: "node22" },
      error: { name, message, fingerprint, stack: `${name}: ${message}\n    at assertNonNegative (/app/src/billing.js:20:24)\n    at preview (/app/src/billing.js:15:3)` },
      trigger: request(-10),
      trail: [{ ...request(-9800), status: 200 }, { ...request(-2100, "starter"), status: 200 }],
      state: {
        tables: {
          tenants: [{ id: "t_kobe", name: "Kobe Coffee", currency: "JPY", email: "u_7f3@example.com" }],
          subscriptions: [{ tenant_id: "t_kobe", plan: "pro", coupon_id: "c_15" }],
          coupons: [{ id: "c_15", percent: 15 }],
        },
        flags: { proration: true }, config: { timezone: "Asia/Tokyo" },
      },
      redaction: {
        policy: "default-v1",
        kept: ["state.tables.tenants[].currency", "state.tables.subscriptions[].plan", "state.tables.coupons[].percent", "state.flags.proration", "trail[].body.plan"],
        pseudonymised: ["state.tables.tenants[].email", "state.tables.tenants[].name"],
        dropped: ["trigger.headers.authorization", "trigger.headers.cookie", "state.tables.tenants[].card.pan", "state.tables.tenants[].card.cvv"],
      },
      environment: {
        services: [], app: { image: "ledgerly:a1b2c3d" },
        machine: { cpus: 2, memoryMiB: 4096, arch: "x64" },
      },
      trace: { source: "sentry", id: "demo-3f9be1" }, subjects: [], signature: "demo-unsigned",
    },
  };
}
