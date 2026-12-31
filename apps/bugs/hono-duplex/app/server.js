// An account service. Requests to /account/* are rewritten to /api/auth/* and handed to the auth app.
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { hono, replayed } from "/opt/capsule/hook.mjs";
import { hook } from "/opt/capsule/service.mjs";

const hooks = hono(hook({ name: "accounts", keep: ["body.device"] }), {
  onError: (error, c) => {
    console.error(error);
    replayed(error, c.req.header("x-capsule-request-id"));
    return c.json({ error: "Internal server error" }, 500);
  },
});
const auth = new Hono();
auth.post("/api/auth/sign-out", async (c) => c.json({ signedOut: (await c.req.json()).device }));

const app = new Hono();
app.get("/health", (c) => c.json({ ok: true }));
app.use(hooks.middleware);
app.all("/account/*", (c) => {
  const url = new URL(c.req.url);
  url.pathname = url.pathname.replace("/account/", "/api/auth/");
  return auth.fetch(new Request(url, c.req.raw));
});
app.onError(hooks.onError);
serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) });
