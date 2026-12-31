// Writes ledgerly-bundle.json, signed with the secret "dev-secret". Run: node fixtures/make.mjs
import { createHash, createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";

const canonical = (v) =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
  : JSON.stringify(v);

const headers = { "x-tenant-id": "ten_kobe", accept: "application/json" };
const request = (method, path, at, extra = {}) => ({ method, path, query: {}, headers, body: null, at, ...extra });

const bundle = {
  version: 1,
  id: "cap_01JGKOBE0000000000000000AA",
  createdAt: "2026-12-30T09:15:00.000Z",
  app: { name: "ledgerly", commit: "a1b2c3d", runtime: "node22" },
  error: {
    name: "InvoiceTotalNegativeError",
    message: "Invoice total is negative",
    stack: "InvoiceTotalNegativeError\n    at src/billing.ts:assertNonNegative",
    fingerprint: createHash("sha1").update("InvoiceTotalNegativeError|src/billing.ts:assertNonNegative").digest("hex"),
  },
  trigger: request("GET", "/api/invoice/preview", "2026-12-30T09:15:00.000Z"),
  trail: [
    request("GET", "/api/invoice/preview", "2026-12-30T09:14:50.000Z", { status: 200 }),
    request("POST", "/api/subscription/plan", "2026-12-30T09:14:57.000Z", { status: 200, body: { plan: "starter" } }),
  ],
  state: {
    tables: {
      tenants: [{ id: "ten_kobe", name: "Kobe Coffee", currency: "JPY" }],
      subscriptions: [{ tenant_id: "ten_kobe", plan_id: "pro", period_start: "2026-12-15", period_end: "2027-01-15", previous_plan_id: null, changed_at: null }],
      coupons: [{ tenant_id: "ten_kobe", percent_off: 15 }],
    },
    flags: {},
    config: {},
  },
  redaction: { policy: "default-v1", kept: ["state.tables.tenants[].currency"], pseudonymised: ["state.tables.tenants[].name"], dropped: ["trigger.headers.authorization"] },
  trace: { source: "none" },
  subjects: [createHmac("sha256", "dev-hmac").update("ten_kobe").digest("hex")],
};
bundle.signature = createHmac("sha256", "dev-secret").update(canonical(bundle)).digest("base64");
writeFileSync(new URL("./ledgerly-bundle.json", import.meta.url), JSON.stringify(bundle, null, 2) + "\n");
