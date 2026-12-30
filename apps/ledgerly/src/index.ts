import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { capsuleSettingsFromEnv } from "./capsule.ts";
import { openDb } from "./db.ts";
import { migrate } from "./migrate.ts";
import { freezeClock } from "./replay.ts";
import { seed } from "./seed.ts";

const replay = process.env.CAPSULE_MODE === "replay";
if (replay && process.env.CAPSULE_CLOCK) freezeClock(process.env.CAPSULE_CLOCK);

const db = await openDb();
await migrate(db);
if (!replay && (await db.query("SELECT 1 FROM tenants LIMIT 1")).rows.length === 0) await seed(db);

const app = createApp({
  db,
  replay: replay ? { token: process.env.CAPSULE_TOKEN ?? "" } : undefined,
  capsule: replay ? undefined : capsuleSettingsFromEnv(),
});

serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 8080) }, ({ port }) => {
  console.log(`Ledgerly listening on http://localhost:${port}${replay ? " (replay mode)" : ""}`);
});
