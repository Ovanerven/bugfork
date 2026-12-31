// Every deployment calls this service, which runs the database migrations that are new.
import { serve } from "/opt/capsule/service.mjs";
import { migrate, pool } from "./migrate.js";

const facts = ["collation", "encoding"];
serve({
  name: "deployer",
  keep: ["migrations.migration", ...facts.map((f) => "environment.services.facts." + f)],
  extend(bugfork) {
    bugfork.state("migrations", async () => ({ migrations: (await pool.query("select name as migration, timestamp as at from kysely_migration order by timestamp")).rows }));
    bugfork.environment(async () => {
      const { rows: [{ version, ...settings }] } = await pool.query(`select version(), datcollate as collation,
        pg_encoding_to_char(encoding) as encoding from pg_database where datname = current_database()`);
      return {
        services: [{ name: "postgres", image: process.env.DB_IMAGE, version, facts: settings }],
        app: { image: process.env.APP_IMAGE, node: process.versions.node },
      };
    });
  },
}, { "POST /deploy": migrate });
