// Bugfork next to Payload: the SDK is called from Payload's afterError hook.
import { readFileSync } from "node:fs";
import pg from "pg";
import { createHook, replayed } from "/opt/capsule/hook.mjs";

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const facts = ["collation", "ctype", "encoding", "timezone"];

const bugfork = createHook({ name: "taskboard", runtime: "node22" }, {
  keep: ["tasks._order", "headers.content-type", ...facts.map((f) => "environment.services.facts." + f)],
});

// One shared board: its rows are the state of any failure.
bugfork.state("board", async () => ({ tasks: (await db.query('select id, title, "_order" from tasks order by id')).rows }));

bugfork.environment(async () => {
  const { rows: [server] } = await db.query(`select version(), datcollate as collation, datctype as ctype,
    pg_encoding_to_char(encoding) as encoding, current_setting('timezone') as timezone
    from pg_database where datname = current_database()`);
  const { version, ...settings } = server;
  const os = /^PRETTY_NAME="?([^"\n]*)/m.exec(readFileSync("/etc/os-release", "utf8"))?.[1];
  return {
    services: [{ name: "postgres", image: process.env.DB_IMAGE.split("@")[0], version, facts: settings }],
    app: { image: process.env.APP_IMAGE, node: process.versions.node, ...(os && { os }) },
  };
});

export const inRequest = (request, run) =>
  bugfork.withRequest({ context: () => ({ sessionKey: "board", trigger: request }) }, run);

export function reportError({ error, req }) {
  bugfork.start(error);
  replayed(error, req.headers.get("x-capsule-request-id"));
}
