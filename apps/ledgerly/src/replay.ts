import { timingSafeEqual } from "node:crypto";
import { REPLAY, type BundleV1 } from "@bugfork/contract";
import type { Hono } from "hono";
import type { Db } from "./db.ts";
import { SeedError, replaceAllRows } from "./tables.ts";

export function freezeClock(iso: string): void {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) throw new Error(`CAPSULE_CLOCK is not a date: ${iso}`);
  Date.now = () => at;
}

function tokenMatches(expected: string, actual: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** Only registered when CAPSULE_MODE=replay. */
export function replayRoutes(app: Hono, options: { db: Db; token: string; commit: string; reset: () => void }): void {
  app.get(REPLAY.healthPath, async (c) => {
    await options.db.query("SELECT 1");
    return c.json({ ok: true, commit: options.commit });
  });

  app.post(REPLAY.seedPath, async (c) => {
    if (!tokenMatches(options.token, c.req.header(REPLAY.tokenHeader) ?? "")) {
      return c.json({ error: "Forbidden" }, 403);
    }
    const state = await c.req.json<BundleV1["state"]>().catch(() => undefined);
    if (!state?.tables) return c.json({ error: "Body must be BundleV1 state" }, 400);
    try {
      await replaceAllRows(options.db, state.tables);
    } catch (error) {
      if (error instanceof SeedError) return c.json({ error: error.message }, 400);
      throw error;
    }
    // A seeded process behaves like a freshly started one.
    options.reset();
    return c.json({ ok: true });
  });
}
