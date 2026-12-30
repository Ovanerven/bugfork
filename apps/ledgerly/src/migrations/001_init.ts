/**
 * Money: `plans.unit_price` is the monthly list price in MAJOR units (49.00 EUR, 8000 JPY).
 * `invoices.total_minor` is in MINOR units (cents for EUR/USD, yen for JPY).
 * Descriptive columns are nullable so that redacted rows can be re-inserted.
 */
export const statements: string[] = [
  `CREATE TABLE tenants (
     id text PRIMARY KEY,
     name text,
     currency text NOT NULL,
     billing_email text,
     owner_name text
   )`,
  `CREATE TABLE plans (
     id text NOT NULL,
     currency text NOT NULL,
     title text,
     unit_price numeric(12,2) NOT NULL,
     PRIMARY KEY (id, currency)
   )`,
  `CREATE TABLE subscriptions (
     tenant_id text PRIMARY KEY REFERENCES tenants(id),
     plan_id text NOT NULL,
     period_start date NOT NULL,
     period_end date NOT NULL,
     previous_plan_id text,
     changed_at date
   )`,
  `CREATE TABLE coupons (
     tenant_id text PRIMARY KEY REFERENCES tenants(id),
     percent_off integer NOT NULL CHECK (percent_off BETWEEN 0 AND 100)
   )`,
  `CREATE TABLE invoices (
     id text PRIMARY KEY,
     tenant_id text NOT NULL REFERENCES tenants(id),
     issued_on date NOT NULL,
     total_minor integer NOT NULL,
     currency text NOT NULL
   )`,
  `CREATE TABLE plan_changes (
     seq serial PRIMARY KEY,
     tenant_id text NOT NULL REFERENCES tenants(id),
     from_plan_id text NOT NULL,
     to_plan_id text NOT NULL,
     prior_previous_plan_id text,
     prior_changed_at date
   )`,
];
