import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const pg = createRequire("/app/package.json")("pg");
const DATABASE_URL = "postgresql://postgres@127.0.0.1:5432/taskboard";
const postgres = (...args) => execFileSync("gosu", ["postgres", "pg_ctl", "-D", process.env.PGDATA, ...args], { stdio: "inherit" });

export default {
  app: { command: ["node", "server.mjs"], port: 3000, ready: "/api/tasks?limit=1", env: { DATABASE_URL } },
  before: () => postgres("-o", "-c listen_addresses=127.0.0.1 -k /tmp", "-l", "/tmp/pg.log", "-w", "start"),
  after: () => postgres("-w", "-m", "fast", "stop"),
  async seed(state) {
    const tasks = state?.tables?.tasks;
    if (!Array.isArray(tasks) || !tasks.every((t) => Number.isInteger(t?.id) && t.id > 0
      && (t._order == null || typeof t._order === "string") && (t.title == null || typeof t.title === "string"))) {
      throw new Error("state.tables.tasks must be rows of id, title and _order");
    }
    const db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
    try {
      await db.query("begin");
      await db.query("delete from tasks");
      for (const t of tasks) await db.query('insert into tasks (id, title, "_order") values ($1, $2, $3)', [t.id, t.title ?? null, t._order ?? null]);
      await db.query("select setval(pg_get_serial_sequence('tasks', 'id'), coalesce(max(id), 0) + 1, false) from tasks");
      await db.query("commit");
    } finally {
      await db.end();
    }
  },
};
