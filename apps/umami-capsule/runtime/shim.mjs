// Replay contract in front of Umami, no dependencies. :8080 -> 127.0.0.1:3000.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import http from "node:http";

const replay = process.env.CAPSULE_MODE === "replay";
const port = Number(process.env.CAPSULE_APP_PORT || 8080);
const upstream = 3000;
const errorFile = process.env.CAPSULE_ERROR_FILE || "/tmp/capsule-last-error";
const DIR = "/opt/capsule";
// Umami drops credentials from the bundle, so replay signs in as the seeded user with a throwaway password.
const PASSWORD = "capsule-demo";
const HASH = "$2b$10$tiyFEIOsn40keYHmBe/XLuJslFFAWjYGcZShhYA5DsClb17RTpYTO";
let userName;
let token;

function psql(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-U", "postgres", "-d", "umami", ...args]);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err.trim()))));
    child.stdin.end(input ?? "");
  });
}

async function seed(state) {
  const tables = state?.tables ?? {};
  const users = tables.user ?? [];
  const data = JSON.stringify({ users, websites: tables.website ?? [] });
  await psql(["-v", "data=" + data, "-v", "hash=" + HASH], `
BEGIN;
SELECT format('TRUNCATE TABLE %s CASCADE', string_agg(format('%I', tablename), ', '))
  FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' \\gexec
INSERT INTO "user" (user_id, username, password, role)
  SELECT id, 'replay-' || id, :'hash', role
  FROM jsonb_to_recordset(:'data'::jsonb -> 'users') AS u(id uuid, role text);
INSERT INTO website (website_id, name, user_id, created_by)
  SELECT id, name, "userId", "userId"
  FROM jsonb_to_recordset(:'data'::jsonb -> 'websites') AS w(id uuid, name text, "userId" uuid);
COMMIT;
`);
  for (const events of tables.website_event ?? []) {
    const count = Math.min(Math.max(Math.trunc(Number(events.count)) || 0, 0), 20000);
    await psql(["-v", "site=" + events.websiteId, "-v", "seed=" + events.seed, "-v", "count=" + count,
      "-v", "start=" + events.start, "-f", DIR + "/events.sql"]);
  }
  userName = users[0] && "replay-" + users[0].id;
  token = undefined;
}

async function login() {
  if (!userName) userName = await psql(["-c", "select username from \"user\" where username like 'replay-%' limit 1"]) || undefined;
  if (!userName) return;
  const res = await fetch(`http://127.0.0.1:${upstream}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: userName, password: PASSWORD }), signal: AbortSignal.timeout(20000),
  });
  if (res.ok) token = (await res.json()).token;
}

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

async function health(res) {
  try {
    await psql(["-c", "select 1"]);
    const up = await fetch(`http://127.0.0.1:${upstream}/api/heartbeat`, { signal: AbortSignal.timeout(1500) });
    if (!up.ok) throw new Error("umami answered " + up.status);
    send(res, 200, { ok: true, commit: process.env.CAPSULE_COMMIT });
  } catch (error) {
    send(res, 503, { ok: false, error: String(error.message).slice(0, 200) });
  }
}

async function proxy(req, res) {
  const headers = { ...req.headers };
  const id = randomUUID();
  if (replay) {
    headers["x-capsule-request-id"] = id;
    if (!headers.authorization && req.url.startsWith("/api/")) {
      if (!token) await login().catch(() => {});
      if (token) headers.authorization = "Bearer " + token;
    }
  }
  const out = http.request({ host: "127.0.0.1", port: upstream, method: req.method, path: req.url, headers }, (answer) => {
    const reply = { ...answer.headers };
    delete reply["x-capsule-fingerprint"];
    if (replay && answer.statusCode >= 500) {
      const file = errorFile + "." + id;
      try {
        reply["x-capsule-fingerprint"] = readFileSync(file, "utf8").trim();
        rmSync(file);
      } catch { /* The error did not reach Next's onRequestError. */ }
    }
    res.writeHead(answer.statusCode, reply);
    answer.pipe(res);
  });
  out.on("error", (error) => (res.headersSent ? res.destroy() : send(res, 502, { error: "umami is not reachable: " + error.message })));
  req.pipe(out);
}

http.createServer((req, res) => {
  const path = req.url.split("?")[0];
  if (path === "/__capsule/health") return void health(res);
  if (path === "/__capsule/seed") {
    const expected = process.env.CAPSULE_TOKEN;
    if (!replay || req.method !== "POST") return send(res, 404, { error: "not found" });
    if (!expected || req.headers["x-capsule-token"] !== expected) return send(res, 401, { error: "bad token" });
    let body = "";
    req.on("data", (d) => {
      body += d;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => seed(JSON.parse(body)).then(
      () => send(res, 200, { ok: true }),
      (error) => send(res, 400, { error: String(error.message).slice(0, 500) })));
    return;
  }
  proxy(req, res).catch((error) => send(res, 502, { error: error.message }));
}).listen(port, "0.0.0.0", () => console.log(`capsule shim on :${port} (${replay ? "replay" : "proxy only"})`));
