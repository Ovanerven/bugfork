// The Bugfork hook. routes/api.ts calls capture() for errors that end in HTTP 500.
import type { Context } from "hono";
import { createHook, hono, replayed } from "/opt/capsule/hook.mjs";
import { db } from "./config/db-sqlite.ts";
import type { AppEnv } from "./middleware/requestUser.ts";

// The user name is already in the request path, so the row keeps it too.
const settings = ["NODE_ENV", "LANG", "LC_ALL", "TZ"];
const bugfork = createHook(
  { name: "aurral", runtime: "node26" },
  { keep: ["users.login", "users.role", ...settings.map((key) => "config." + key)] },
);
bugfork.state("aurral", ({ sessionKey }) => ({
  users: db.prepare("SELECT id, username AS login, role FROM users WHERE id = ?").all(sessionKey),
}));
bugfork.config(() =>
  Object.fromEntries(settings.flatMap((key) => (key in process.env ? [[key, process.env[key]]] : []))),
);
bugfork.environment(() => ({
  services: [],
  app: { image: "aurral:3.4.1-compose", node: process.version, os: "debian 13" },
}));

const hooks = hono(bugfork, {
  sessionKey: (c: Context<AppEnv>) => String(c.var.user?.id ?? ""),
  subjectIds: (c: Context<AppEnv>) => (c.var.user ? [String(c.var.user.id)] : []),
  onError: (_error: Error, c: Context<AppEnv>) => c.json({ error: "Internal server error" }, 500),
});

export function capture(error: Error, c: Context<AppEnv>) {
  replayed(error, c.req.header("x-capsule-request-id"));
  return hooks.onError(error, c);
}
