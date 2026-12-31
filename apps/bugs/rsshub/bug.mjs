import { writeFileSync } from "node:fs";
import http from "node:http";

const replay = process.env.CAPSULE_MODE === "replay";
const FILE = "/tmp/upstream-responses.json";

// Outside replay mode the route's web page comes from this stand-in (ours, synthetic).
const page = `<!DOCTYPE html><html><head><title>Hottest deals</title></head><body><script>window.__INITIAL_STATE__ = ${JSON.stringify({
  widgets: { hottestWidget: { threads: [
    { title: "Example kettle", mainImage: { path: "threads/raw/a", name: "1_1" }, temperature: 812, displayPrice: "£12.00", url: "https://www.hotukdeals.com/deals/example-kettle-1" },
    { title: "Example headphones", mainImage: { path: "threads/raw/b", name: "2_1" }, temperature: 455, displayPrice: "£30.00", url: "https://www.hotukdeals.com/deals/example-headphones-2" },
  ] } },
})};</script></body></html>`;

export default {
  app: {
    command: ["node", "--max-http-header-size=32768", "--import", "tsx", "lib/index.ts"],
    port: 1200,
    ready: "/healthz",
    env: { NODE_ENV: "production", UPSTREAM_FIXTURE: replay ? "" : "http://127.0.0.1:9000" },
  },
  before() {
    writeFileSync(FILE, "[]");
    if (replay) return;
    http.createServer((_, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page)).listen(9000, "127.0.0.1");
  },
  seed(state) {
    const rows = state?.tables?.upstream_responses ?? [];
    const valid = (r) => typeof r?.url === "string" && /^https?:\/\//.test(r.url) && typeof r.body === "string" && Number.isInteger(r.status) && r.status >= 200 && r.status <= 599;
    if (!Array.isArray(rows) || !rows.every(valid)) throw new Error("upstream_responses needs url, status and body");
    writeFileSync(FILE, JSON.stringify(rows.map(({ url, status, body }) => ({ url, status, body }))));
  },
};
