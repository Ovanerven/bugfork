import type { Db } from "./db.ts";
import { statements as init } from "./migrations/001_init.ts";

const migrations: [string, string[]][] = [["001_init", init]];

export async function migrate(db: Db): Promise<void> {
  await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)");
  for (const [name, statements] of migrations) {
    const { rows } = await db.query("SELECT 1 FROM schema_migrations WHERE name = $1", [name]);
    if (rows.length) continue;
    await db.transaction(async (tx) => {
      for (const statement of statements) await tx.query(statement);
      await tx.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    });
  }
}
