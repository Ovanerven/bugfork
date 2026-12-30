import { createCapsule, type CapsuleOptions, type RequestRecord } from "../src/index.ts";

export const options: CapsuleOptions = {
  app: { name: "ledgerly", commit: "a1b2c3", runtime: "node22" },
  endpoint: "https://ingest.invalid/capsules",
  ingestSecret: "test-ingest", hmacKey: "test-subject", appRoot: "/demo",
};

export function sdk(overrides: Partial<CapsuleOptions> = {}) {
  return createCapsule({ ...options, sample: 0, ...overrides });
}

export function record(path = "/api/invoice/preview"): RequestRecord {
  return {
    path, method: "GET", headers: {}, query: {}, body: null, at: "2026-12-30T00:00:00.000Z",
  };
}

export const ctx = { sessionKey: "t1", trigger: record() };

export function failure() {
  const err = new Error("Invoice total is negative for demo@example.com");
  err.name = "InvoiceTotalNegativeError";
  err.stack = err.name + ": " + err.message + "\n" +
    "    at dependency (/demo/node_modules/billing/lib.js:1:2)\n" +
    "    at async processTicksAndRejections (node:internal/process/task_queues:95:5)\n" +
    "    at assertNonNegative (file:///demo/src/billing.ts:22:11)\n" +
    "    at preview (/demo/src/app.ts:33:1)";
  return err;
}
