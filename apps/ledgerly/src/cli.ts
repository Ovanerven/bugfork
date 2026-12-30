import { openDb } from "./db.ts";
import { migrate } from "./migrate.ts";
import { seed } from "./seed.ts";

const [command, flag] = process.argv.slice(2);
const db = await openDb();
await migrate(db);
if (command === "seed") {
  const { rows } = await db.query("SELECT 1 FROM tenants LIMIT 1");
  if (rows.length === 0 || flag === "--reset") await seed(db);
}
await db.close();
