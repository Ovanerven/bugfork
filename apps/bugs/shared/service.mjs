// The HTTP part of the small services: JSON routes, with the Bugfork SDK around each request.
import { readFileSync } from "node:fs";
import http from "node:http";
import { createHook, replayed } from "./hook.mjs";

/** `keep` lists the request fields and `settings` the environment variables that a bundle may hold. `extend` adds more. */
export function hook({ name, keep = [], settings = [], extend }) {
  const bugfork = createHook({ name, runtime: "node" + process.versions.node.split(".")[0] },
    { keep: ["error.message", "headers.content-type", ...keep, ...settings.map((s) => "config." + s)] });
  bugfork.config(() => Object.fromEntries(settings.flatMap((s) => (s in process.env ? [[s, process.env[s]]] : []))));
  const os = /^PRETTY_NAME="?([^"\n]*)/m.exec(readFileSync("/etc/os-release", "utf8"))?.[1];
  bugfork.environment(() => ({ services: [], app: { image: process.env.APP_IMAGE, node: process.versions.node, os } }));
  extend?.(bugfork);
  return bugfork;
}

/** routes: { "POST /path": async ({ body, query, headers }) => answer } */
export function serve(options, routes) {
  const bugfork = hook(options);
  return http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/health") return send(200, { ok: true });
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) return send(404, { error: "not found" });
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const query = Object.fromEntries(url.searchParams);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    const trigger = { method: req.method, path: url.pathname, query, headers: req.headers, body, at: new Date().toISOString() };
    await bugfork.withRequest({ context: () => ({ sessionKey: "service", trigger }) }, async () => {
      try {
        send(200, await route({ body, query, headers: req.headers }));
      } catch (error) {
        console.error(error);
        bugfork.start(error);
        replayed(error, req.headers["x-capsule-request-id"]);
        send(500, { error: "Internal server error" });
      }
    });
  }).listen(Number(process.env.PORT ?? 3000), () => console.log("ready"));
}
