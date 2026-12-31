import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const pg = createRequire("/app/package.json")("pg");
const DATABASE_URL = "postgresql://postgres@127.0.0.1:5432/deployer";
const postgres = (...args) => execFileSync("gosu", ["postgres", "pg_ctl", "-D", process.env.PGDATA, ...args], { stdio: "inherit" });

export default {
  app: { command: ["node", "server.js"], port: 3000, ready: "/health", env: { DATABASE_URL } },
  before: () => postgres("-o", "-c listen_addresses=127.0.0.1 -k /tmp", "-l", "/tmp/pg.log", "-w", "start"),
  after: () => postgres("-w", "-m", "fast", "stop"),
  async seed(state) {
    const rows = state?.tables?.migrations;
    if (!Array.isArray(rows) || !rows.every((r) => typeof r?.migration === "string" && typeof r.at === "string")) {
      throw new Error("state.tables.migrations must be rows of migration and at");
    }
    const db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
    try {
      await db.query("begin");
      await db.query("delete from kysely_migration");
      for (const r of rows) await db.query("insert into kysely_migration (name, timestamp) values ($1, $2)", [r.migration, r.at]);
      await db.query("commit");
    } finally {
      await db.end();
    }
  },
};
