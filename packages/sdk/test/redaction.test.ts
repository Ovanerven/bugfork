import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { hashSubject, type Policy, type Row } from "../src/index.ts";
import { ctx, failure, options, record, sdk } from "./fixture.ts";

async function redact(row: Row, policy?: Policy) {
  const c = sdk({ policy });
  c.state("tenant", async () => ({ tenants: [row] }));
  const bundle = await c.capture(failure(), ctx);
  return bundle.state.tables.tenants![0]!;
}

it("drops secret keys and secret-shaped values even when explicitly kept", async () => {
  const input = {
    password: 1, client_secret: 2, accessToken: true, apiKey: 3, Authorization: "yes",
    cookie: "sid", sessionId: 7, credentials: { id: 8 },
    jwt: "eyJhbGciOiJIUzI1NiJ9.eyJpZCI6MX0.fake", aws: "AKIAIOSFODNN7EXAMPLE",
    stripe: "sk_test_example", public: "pk_live_example", other: "Bearer mock",
  };
  expect(await redact(input, { keep: Object.keys(input).map(k => "tenants." + k) })).toEqual({});
});

it("drops Luhn PANs, IBANs, CVV/CVC and substitutes test cards", async () => {
  const input = {
    card: { brand: "mastercard", last4: "1234", exp: 12, number: "5555555555554444" },
    payment_card: { brand: "unknown", last4: "1234", cvc: "123" },
    reference: "card 4242 4242 4242 4242", payment: 4111111111111111,
    iban: "DE89370400440532013000", other: "GB82 WEST 1234 5698 7654 32",
    cvv: 123, cvc2: 456, pan: "nonstandard", cardNumber: "1234",
    order: "4111111111111112",
  };
  expect(await redact(input, { keep: Object.keys(input).map(k => "tenants." + k) })).toEqual({
    card: { brand: "mastercard", last4: "4242" }, payment_card: { brand: "visa", last4: "4242" },
    order: "4111111111111112",
  });
});

it("keeps base64 that only looks like an IBAN, and still drops real and mistyped ones", async () => {
  const kept = {
    left: "hQEMA1+DE12abcdefghijklmnop", right: "GB99abcdefghijklmnopq/9sK", padded: "xx/FR12abcdefghijklmn==",
  };
  const dropped = {
    slashes: "ref/DE89370400440532013000/x", plus: "GB82WEST12345698765432+", spaced: "+GB82 WEST 1234 5698 7654 32 thanks",
    second: "+AB12 DE89370400440532013000", mistyped: "DE89370400440532013001", assigned: "iban=DE89370400440532013001",
  };
  const input = { ...kept, ...dropped };
  expect(await redact(input, { keep: Object.keys(input).map(k => "tenants." + k) })).toEqual(kept);
});

it("pseudonymises direct identifiers consistently by value, even across fields", async () => {
  const input = { name: "Synthetic Owner", email: "demo@example.com", billing_email: "demo@example.com",
    phone: "+15550123456", address: "9 Demo Road", ip: "192.0.2.1", contact: "demo@example.com" };
  const output = await redact(input, { keep: Object.keys(input).map(k => "tenants." + k) });
  expect(output).toEqual(await redact(input));
  expect(output).toMatchObject({
    email: expect.stringMatching(/@example\.invalid$/), name: expect.stringMatching(/^Person /),
    phone: expect.stringMatching(/^\+1555/), address: expect.stringContaining("Example Street"),
    ip: expect.stringMatching(/^192\.0\.2\./), billing_email: output.email, contact: output.email,
  });
  for (const value of Object.values(input)) expect(Object.values(output)).not.toContain(value);
});

it("drops unknown strings, keeps dates and scalars, and handles nested objects and arrays", async () => {
  const row = { id: "ten_kobe", planId: "starter", foreign_id: "inv_1", currency: "JPY",
    created: "2026-12-30", date: new Date("2026-12-30"), count: 15, active: true,
    note: "free text", tags: ["free text", 1], prices: [{ plan: "starter", other: "unknown" }] };
  expect(await redact(row, { keep: ["tenants.currency", "tenants.prices.plan"] })).toEqual({
    id: "ten_kobe", planId: "starter", foreign_id: "inv_1", currency: "JPY", created: "2026-12-30",
    date: "2026-12-30T00:00:00.000Z", count: 15, active: true, tags: [1], prices: [{ plan: "starter" }],
  });
});

it("shares ID replacements across foreign keys, omits forbidden tables and indexes hashed subjects", async () => {
  const c = sdk({ policy: { remapIds: true, forbiddenTables: ["health"] } });
  c.state("tenant", async () => ({
    tenants: [{ id: "t1" }], invoices: [{ tenant_id: "t1", id: 11 }], Health: [{ id: "never" }],
  }));
  const bundle = await c.capture(failure(), { ...ctx, subjectIds: ["t1", "t1"] });
  expect(bundle.state.tables.tenants![0]!.id).toBe(bundle.state.tables.invoices![0]!.tenant_id);
  expect(bundle.state.tables.tenants![0]!.id).not.toBe("t1");
  expect(bundle.state.tables.invoices![0]!.id).not.toBe(11);
  expect(bundle.state.tables).not.toHaveProperty("Health");
  expect(bundle.redaction.dropped).toContain("state.tables.Health");
  const expected = createHmac("sha256", options.hmacKey).update("t1").digest("hex");
  expect(bundle.subjects).toEqual([expected]);
  expect(hashSubject("t1", options.hmacKey)).toBe(expected);
});

it("applies the policy across all surfaces and reports dotted paths without raw values", async () => {
  const c = sdk({ policy: { keep: ["headers.x-tenant-id", "headers.authorization", "body.plan", "config.zone",
    "flags.variant", "query.sort", "tenants.currency", "config.deep.apiKey"] } });
  const req = {
    ...record("/api/test?token=never"), headers: { authorization: "never", "X-Tenant-Id": "t1", "x-extra": "never" },
    body: { plan: "starter", note: "never", email: "demo@example.com" },
    query: { sort: "asc", q: "never", token: "never" },
  };
  c.recordRequest("t1", req);
  c.config(() => ({ zone: "eu", deep: { apiKey: "never", enabled: true }, other: "never" }));
  c.flags(() => ({ enabled: true, variant: "blue", label: "never", password: 123 }));
  c.state("tenant", () => ({ tenants: [{ currency: "JPY", name: "never" }] }));
  const bundle = await c.capture(failure(), { ...ctx, trigger: req });
  expect(JSON.stringify(bundle)).not.toMatch(/never|demo@example\.com/);
  expect(bundle.trail[0]).toEqual(bundle.trigger);
  expect(bundle.trigger).toMatchObject({ headers: { "x-tenant-id": "t1" }, path: "/api/test",
    body: { plan: "starter" }, query: { sort: "asc" } });
  expect(bundle.state.config).toEqual({ zone: "eu", deep: { enabled: true } });
  expect(bundle.state.flags).toEqual({ enabled: true, variant: "blue" });
  expect(bundle.redaction.policy).toBe("default-v1");
  expect(bundle.redaction.kept).toContain("state.tables.tenants[].currency");
  expect(bundle.redaction.pseudonymised).toContain("trail[].body.email");
  expect(bundle.redaction.dropped).toEqual(expect.arrayContaining(["state.config.deep.apiKey", "trigger.headers.authorization"]));
});

it("prevents unsafe object keys from escaping through output or the report", async () => {
  const c = sdk();
  const body = JSON.parse('{"__proto__":{"id":1},"constructor":3,"private@example.com":true,"nested.value":42}');
  const bundle = await c.capture(failure(), { ...ctx, trigger: { ...record(), body } });
  expect(bundle.trigger.body).toEqual({});
  expect(JSON.stringify(bundle)).not.toMatch(/private@example|__proto__|constructor|nested.value/);
});

it("skips forbidden and secret getters, and replaces payment rows and card arrays", async () => {
  const c = sdk({ policy: { forbiddenTables: ["health"] } });
  c.state("tenant", () => ({
    get health(): never { throw new Error("should not read this table"); },
    payment_cards: [{ brand: "visa", number: "4111111111111111", last4: 1111 }],
    tenants: [{ cards: [{ expiration: 2030, cvc: 111 }], get password(): never { throw new Error("secret"); } }],
  }));
  const bundle = await c.capture(failure(), ctx);
  expect(bundle.state.tables).toEqual({
    payment_cards: [{ brand: "visa", last4: "4242" }],
    tenants: [{ cards: [{ brand: "visa", last4: "4242" }] }],
  });
});

it("scrubs encoded identifiers, secrets, and embedded query strings from paths", async () => {
  const bundle = await sdk().capture(failure(), {
    ...ctx, trigger: record("/api/demo%40example.com/token/synthetic/4242424242424242?raw=secret"),
  });
  expect(bundle.trigger.path).toBe("/api/[redacted]/token/[redacted]/[redacted]");
});

import { describe } from "vitest";
import { sensitive } from "../src/redaction.ts";
describe("card detection vs timestamps", () => {
  it("keeps millisecond epoch timestamps that happen to pass Luhn", () => {
    // find one Luhn-valid ms timestamp to prove the exclusion matters
    let ts = 1767225600000;
    const luhnOk = (d: string) => { let s = 0, dbl = false; for (let i = d.length - 1; i >= 0; i--) { let n = +d[i]!; if (dbl) n = n * 2 - (n > 4 ? 9 : 0); s += n; dbl = !dbl; } return s % 10 === 0; };
    while (!luhnOk(String(ts))) ts++;
    expect(sensitive(String(ts))).toBe(false);
    expect(sensitive(`startAt=${ts}`)).toBe(false);
  });
  it("still drops real test card numbers", () => {
    expect(sensitive("4242424242424242")).toBe(true);
    expect(sensitive("4222222222222")).toBe(true); // 13-digit Visa test PAN
  });
});
