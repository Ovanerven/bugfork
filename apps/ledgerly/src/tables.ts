import type { Db } from "./db.ts";

/** Insert order respects foreign keys. */
export const TABLES: Record<string, string[]> = {
  tenants: ["id", "name", "currency", "billing_email", "owner_name"],
  plans: ["id", "currency", "title", "unit_price"],
  subscriptions: ["tenant_id", "plan_id", "period_start", "period_end", "previous_plan_id", "changed_at"],
  coupons: ["tenant_id", "percent_off"],
  invoices: ["id", "tenant_id", "issued_on", "total_minor", "currency"],
};

export class SeedError extends Error {
  override name = "SeedError";
}

/** Empties every table and inserts exactly the given rows. */
export async function replaceAllRows(db: Db, tables: Record<string, Record<string, unknown>[]>): Promise<void> {
  for (const [table, rows] of Object.entries(tables)) {
    if (!Object.hasOwn(TABLES, table)) throw new SeedError(`unknown table ${table}`);
    if (!Array.isArray(rows)) throw new SeedError(`rows of ${table} must be an array`);
    for (const row of rows) {
      const unknown = Object.keys(row).find((column) => !TABLES[table]!.includes(column));
      if (unknown) throw new SeedError(`unknown column ${table}.${unknown}`);
    }
  }
  await db.transaction(async (tx) => {
    await tx.query(`TRUNCATE plan_changes, ${Object.keys(TABLES).join(", ")} RESTART IDENTITY CASCADE`);
    for (const table of Object.keys(TABLES)) {
      for (const row of tables[table] ?? []) {
        const columns = Object.keys(row);
        const placeholders = columns.map((_, i) => `$${i + 1}`);
        await tx.query(
          `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`,
          columns.map((column) => row[column]),
        );
      }
    }
  });
}
