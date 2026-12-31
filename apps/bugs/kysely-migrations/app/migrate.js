// The migrations of this service, and the call that every deployment makes.
import { Kysely, Migrator, PostgresDialect } from "kysely";
import pg from "pg";

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
const migrations = {
  "2024-01-01-create-table": { up: (db) => db.schema.createTable("parcels").addColumn("id", "serial").execute() },
  "2024-01-01.2-update-table": { up: (db) => db.schema.alterTable("parcels").addColumn("weight", "integer").execute() },
};

export async function migrate() {
  const { error, results } = await new Migrator({ db, provider: { getMigrations: async () => migrations } }).migrateToLatest();
  if (error) throw error;
  return { applied: results.length };
}
