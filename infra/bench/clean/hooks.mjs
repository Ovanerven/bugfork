// Where Bugfork's code sits in the apps, and what the cleaned copy has there. The same list works in both directions:
// an image build cleans an app with it, and bench.mjs turns a patch for the cleaned app into one for production.
//   node hooks.mjs <bug>    cleans the app in the current folder
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SERVE = ['import { serve } from "/opt/capsule/service.mjs";', 'import { serve } from "/opt/web/serve.mjs";'];
/** A small service: the recording options of `serve` go away. */
const small = (options) => ({ pairs: [["server.js", ...SERVE], ["server.js", `serve(${options}, {`, "serve({"]] });
const HONO = ['import { Hono } from "hono";\nimport { hono, replayed } from "/opt/capsule/hook.mjs";\nimport { hook } from "/opt/capsule/service.mjs";\n', 'import { Hono } from "hono";\n'];
const HEALTH = ['app.get("/health", (c) => c.json({ ok: true }));\napp.use(hooks.middleware);\n', 'app.get("/health", (c) => c.json({ ok: true }));\n'];
const ON_ERROR = ["app.onError(hooks.onError);", `app.onError((error, c) => {
  console.error(error);
  return c.json({ error: "Internal server error" }, 500);
});`];

/** removed: whole files of Bugfork. pairs: [file, in production, in the cleaned copy]. */
export const hooks = {
  "dd-trace": small('{ name: "prices", keep: ["query.item"] }'),
  "lobehub-timezone": small('{ name: "chat-page", keep: ["headers.cf-ipcountry"] }'),
  "luxon-tamil": small('{ name: "appointments", keep: ["body.when", "body.locale"] }'),
  "next-auth-empty-url": small('{ name: "website", settings: ["NEXTAUTH_URL", "VERCEL_URL"] }'),
  "node-buffer-pool": small('{ name: "sensors", keep: ["body.sensor", "body.count", "body.samples"] }'),
  "node-fetch": small('{ name: "collector" }'),
  "node-locale-date": small('{ name: "reports", keep: ["query.at", "query.zone"] }'),
  "node-readline": small('{ name: "importer", keep: ["body.lines"] }'),
  "node-tls-ipv6": small('{ name: "shop" }'),
  "powertools-tz": small('{ name: "orders", keep: ["body.sku", "body.quantity"], settings: ["TZ"] }'),
  "hono-duplex": { pairs: [["server.js", ...HONO], ["server.js", ...HEALTH], ["server.js", ...ON_ERROR], ["server.js", `const hooks = hono(hook({ name: "accounts", keep: ["body.device"] }), {
  onError: (error, c) => {
    console.error(error);
    replayed(error, c.req.header("x-capsule-request-id"));
    return c.json({ error: "Internal server error" }, 500);
  },
});
const auth = new Hono();
`, "const auth = new Hono();\n"]] },
  "hono-headers": { pairs: [["server.js", ...HONO], ["server.js", ...HEALTH], ["server.js", ...ON_ERROR], ["server.js", `const hooks = hono(hook({ name: "badges" }), {
  sessionKey: () => "badges",
  onError: (error, c) => {
    console.error(error);
    replayed(error, c.req.header("x-capsule-request-id"));
    return c.json({ error: "Internal server error" }, 500);
  },
});
const app = new Hono();
`, "const app = new Hono();\n"]] },
  "kysely-migrations": { pairs: [["server.js", ...SERVE], ["server.js", "import { migrate, pool } from", "import { migrate } from"], ["server.js", `const facts = ["collation", "encoding"];
serve({
  name: "deployer",
  keep: ["migrations.migration", ...facts.map((f) => "environment.services.facts." + f)],
  extend(bugfork) {
    bugfork.state("migrations", async () => ({ migrations: (await pool.query("select name as migration, timestamp as at from kysely_migration order by timestamp")).rows }));
    bugfork.environment(async () => {
      const { rows: [{ version, ...settings }] } = await pool.query(\`select version(), datcollate as collation,
        pg_encoding_to_char(encoding) as encoding from pg_database where datname = current_database()\`);
      return {
        services: [{ name: "postgres", image: process.env.DB_IMAGE, version, facts: settings }],
        app: { image: process.env.APP_IMAGE, node: process.versions.node },
      };
    });
  },
}, { "POST /deploy": migrate });`, 'serve({ "POST /deploy": migrate });']] },
  openpgp: { removed: ["bugfork.js"], pairs: [
    ["server.js", 'import openpgp from "openpgp";\nimport { bugfork, reportError } from "./bugfork.js";\n', 'import openpgp from "openpgp";\n'],
    ["server.js", 'app.use(express.json({ limit: "64kb" }), bugfork.middleware);', 'app.use(express.json({ limit: "64kb" }));'],
    ["server.js", "app.use(bugfork.errorMiddleware, (error, req, res, next) => {\n  console.error(error);\n  reportError(error, req);\n", "app.use((error, req, res, next) => {\n  console.error(error);\n"],
  ] },
  "immich-empty-album": { pairs: [
    ["dist/middleware/global-exception.filter.js", '    catch(error, host) {\n        require("/opt/capsule/capture.cjs")(error, host.switchToHttp().getRequest());\n', "    catch(error, host) {\n"],
    ["dist/middleware/error.interceptor.js", '            (0, logger_1.logGlobalError)(this.logger, error);\n            require("/opt/capsule/capture.cjs")(error, context.switchToHttp().getRequest());\n', "            (0, logger_1.logGlobalError)(this.logger, error);\n"],
  ] },
  "web-check": { pairs: [
    ["server.js", "const app = express();\napp.use((await import('/opt/capsule/bug.mjs')).capture());\n", "const app = express();\n"],
    ["dist/server/entry.mjs", "    } catch (err) {\n      globalThis.bugforkCapture?.(err, req, res);\n      res.statusCode = 500;\n      res.end(\"Internal Server Error\");\n", "    } catch (err) {\n      res.statusCode = 500;\n      res.end(\"Internal Server Error\");\n"],
  ] },
  rsshub: { removed: ["lib/bugfork.ts"], pairs: [
    ["lib/app-bootstrap.tsx", "import api from '@/api';\nimport { bugforkMiddleware } from '@/bugfork';\n", "import api from '@/api';\n"],
    ["lib/app-bootstrap.tsx", "app.use(bugforkMiddleware);\napp.use(trimTrailingSlash());", "app.use(trimTrailingSlash());"],
    ["lib/errors/index.tsx", "import { captureError } from '@/bugfork';\nimport { config } from '@/config';", "import { config } from '@/config';"],
    ["lib/errors/index.tsx", "            ctx.status(503);\n            captureError(error, ctx);\n            break;\n    }\n", "            ctx.status(503);\n            break;\n    }\n"],
  ] },
  aurral: { removed: ["backend/bugfork.ts"], pairs: [
    ["backend/routes/api.ts", 'import type { AppEnv } from "../middleware/requestUser.ts";\nimport { capture } from "../bugfork.ts";\n', 'import type { AppEnv } from "../middleware/requestUser.ts";\n'],
    ["backend/routes/api.ts", "  return capture(error, c);", '  return c.json({ error: "Internal server error" }, 500);'],
  ] },
  payload: { removed: ["bugfork.mjs"], pairs: [
    ["config.mjs", 'import { buildConfig } from "payload";\nimport { reportError } from "./bugfork.mjs";\n', 'import { buildConfig } from "payload";\n'],
    ["config.mjs", "  hooks: { afterError: [reportError] },\n  collections: [{", "  collections: [{"],
    ["server.mjs", 'import { inRequest } from "./bugfork.mjs";\nimport config from "./config.mjs";', 'import config from "./config.mjs";'],
    ["server.mjs", `http.createServer(async (req, res) => {
`, `async function answerTo(req, url, raw, body) {
  const moved = /^\\/api\\/tasks\\/(\\d+)\\/move$/.exec(url.pathname);
  if (req.method === "POST" && moved) return move(Number(moved[1]), body ?? {}, req.headers);
  if (url.pathname === "/api/tasks" || url.pathname.startsWith("/api/tasks/")) return call(req.method, req.url, req.headers, raw);
  return Response.json({ error: "not found" }, { status: 404 });
}

http.createServer(async (req, res) => {
`],
    ["server.mjs", '    const url = new URL(req.url, "http://localhost");\n    const chunks = [];', '    const url = new URL(req.url, "http://localhost"), chunks = [];'],
    ["server.mjs", `    const request = {
      method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams),
      headers: req.headers, body, at: new Date().toISOString(),
    };
    const moved = /^\\/api\\/tasks\\/(\\d+)\\/move$/.exec(url.pathname);
    const answer = await inRequest(request, () => {
      if (req.method === "POST" && moved) return move(Number(moved[1]), body ?? {}, req.headers);
      if (url.pathname === "/api/tasks" || url.pathname.startsWith("/api/tasks/")) return call(req.method, req.url, req.headers, raw);
      return Response.json({ error: "not found" }, { status: 404 });
    });
`, "    const answer = await answerTo(req, url, raw, body);\n"],
    ["server.mjs", '}).listen(Number(process.env.PORT ?? 3000), "127.0.0.1", ()', "}).listen(Number(process.env.PORT ?? 3000), ()"],
  ] },
};

hooks.umami = { removed: ["src/capsule.ts", "src/instrumentation.ts", "capsule-sdk"], pairs: [
  ["package.json", '  "dependencies": {\n    "@capsule/sdk": "file:./capsule-sdk",\n', '  "dependencies": {\n'],
] };

/** to: 2 makes the cleaned text, 1 the text in production. */
export function change(bug, file, text, to) {
  for (const pair of hooks[bug].pairs) {
    if (pair[0] !== file) continue;
    const from = pair[3 - to];
    if (text.split(from).length !== 2) throw new Error(`${bug}, ${file}: expected once: ${from.slice(0, 120)}`);
    text = text.replace(from, () => pair[to]);
  }
  return text;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const bug = process.argv[2];
  for (const file of new Set(hooks[bug].pairs.map((p) => p[0]))) writeFileSync(file, change(bug, file, readFileSync(file, "utf8"), 2));
  for (const file of hooks[bug].removed ?? []) rmSync(file, { recursive: true });
}
