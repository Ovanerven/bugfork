// The HTTP part of the service: JSON routes.
import http from "node:http";

/** routes: { "POST /path": async ({ body, query, headers }) => answer } */
export function serve(routes) {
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
    try {
      send(200, await route({ body, query, headers: req.headers }));
    } catch (error) {
      console.error(error);
      send(500, { error: "Internal server error" });
    }
  }).listen(Number(process.env.PORT ?? 3000), () => console.log("ready"));
}
