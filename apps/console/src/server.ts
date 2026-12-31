import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import type { BugforkBackend } from "@bugfork/mcp/backend";

const assets = new Map([
  ["/", ["../public/index.html", "text/html"]],
  ["/style.css", ["../public/style.css", "text/css"]],
  ["/icon.svg", ["../public/icon.svg", "image/svg+xml"]],
  ["/client.js", ["./client.js", "text/javascript"]],
  ["/compare.js", ["./compare.js", "text/javascript"]],
] as const);

export function consoleServer(backend: BugforkBackend, demo = false) {
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'");
    const host = req.headers.host ?? "";
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) || req.headers["sec-fetch-site"] === "cross-site") {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET" }).end();
      return;
    }
    const route = req.url?.split("?")[0];
    try {
      if (route === "/data") {
        const [capsules, audit] = await Promise.all([backend.list(), backend.audit()]);
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ capsules, audit, demo }));
        return;
      }
      for (const [url, [path, type]] of assets) {
        if (route !== url) continue;
        const file = await readFile(new URL(path, import.meta.url));
        res.writeHead(200, { "Content-Type": type + "; charset=utf-8" }).end(file);
        return;
      }
      res.writeHead(404).end();
    } catch (error) {
      console.error("Console request failed", error instanceof Error ? error.message : "unknown error");
      res.writeHead(502).end("Capsule data unavailable");
    }
  });
}
