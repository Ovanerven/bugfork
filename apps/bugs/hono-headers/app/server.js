// Serves a small status badge.
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { hono, replayed } from "/opt/capsule/hook.mjs";
import { hook } from "/opt/capsule/service.mjs";

const HEADERS = { "content-type": "image/svg+xml" };
const badge = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20"><text y="15">up</text></svg>');
const hooks = hono(hook({ name: "badges" }), {
  sessionKey: () => "badges",
  onError: (error, c) => {
    console.error(error);
    replayed(error, c.req.header("x-capsule-request-id"));
    return c.json({ error: "Internal server error" }, 500);
  },
});
const app = new Hono();
app.get("/health", (c) => c.json({ ok: true }));
app.use(hooks.middleware);
app.get("/badge.svg", (c) => c.body(badge, 200, HEADERS));
app.onError(hooks.onError);
serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) });
