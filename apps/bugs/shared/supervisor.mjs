// Runs one app as a child process behind :8080 and implements the replay contract. No dependencies.
// What differs per app is in /opt/capsule/bug.mjs, see apps/bugs/README.md.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { openSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import bug from "/opt/capsule/bug.mjs";

const LOG = "/var/log/capsule-app.log";
const SOCKET = "/tmp/capsule-restart.sock";
const replay = process.env.CAPSULE_MODE === "replay";
const { command, port, ready } = bug.app;
const log = openSync(LOG, "a");
let child;

function start() {
  const me = child = spawn(command[0], command.slice(1), {
    cwd: "/app", env: { ...process.env, PORT: String(port), ...bug.app.env }, stdio: ["ignore", log, log],
  });
  me.on("error", (error) => console.error("app did not start: " + error.message));
  me.on("exit", (code, signal) => (me.gone = signal ?? String(code)));
}

const answers = () => fetch(`http://127.0.0.1:${port}${ready}`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);

/** Loads the code on disk. The app going away never stops the machine. */
async function restart() {
  const from = readFileSync(LOG).length;
  const old = child;
  if (!old.gone) {
    const gone = new Promise((done) => old.once("exit", done));
    old.kill();
    const force = setTimeout(() => old.kill("SIGKILL"), 5000);
    await gone;
    clearTimeout(force);
  }
  start();
  for (const until = Date.now() + 60_000; Date.now() < until; await new Promise((r) => setTimeout(r, 50))) {
    if (child.gone) break;
    if (await answers()) return;
  }
  throw new Error(readFileSync(LOG).subarray(from).toString().slice(-3000) || "the app did not answer");
}

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

async function seed(req, res) {
  if (!replay || req.method !== "POST") return send(res, 404, { error: "not found" });
  if (!process.env.CAPSULE_TOKEN || req.headers["x-capsule-token"] !== process.env.CAPSULE_TOKEN) return send(res, 401, { error: "bad token" });
  let body = "";
  for await (const chunk of req) if ((body += chunk).length > 1_000_000) return send(res, 413, { error: "too large" });
  try {
    await bug.seed(JSON.parse(body));
    send(res, 200, { ok: true });
  } catch (error) {
    send(res, 400, { error: String(error.message).slice(0, 500) });
  }
}

async function proxy(req, res) {
  const headers = { ...req.headers };
  const id = randomUUID();
  if (replay) Object.assign(headers, { "x-capsule-request-id": id }, await bug.headers?.(req));
  const out = http.request({ host: "127.0.0.1", port, method: req.method, path: req.url, headers }, (answer) => {
    const reply = { ...answer.headers };
    delete reply["x-capsule-fingerprint"];
    if (replay && answer.statusCode >= 500) {
      try {
        reply["x-capsule-fingerprint"] = readFileSync(`/tmp/capsule-error.${id}`, "utf8");
        rmSync(`/tmp/capsule-error.${id}`);
      } catch { /* The error did not reach the hook. */ }
    }
    res.writeHead(answer.statusCode, reply);
    answer.pipe(res);
  });
  out.on("error", (error) => (res.headersSent ? res.destroy() : send(res, 502, { error: "the app is not reachable: " + error.message })));
  req.pipe(out);
}

await bug.before?.();
start();
rmSync(SOCKET, { force: true });
http.createServer((_, res) => restart().then(() => send(res, 200, {}), (error) => send(res, 500, { error: error.message }))).listen(SOCKET);
http.createServer((req, res) => {
  const path = req.url.split("?")[0];
  const handled = path === "/__capsule/health"
    ? answers().then((ok) => send(res, ok ? 200 : 503, { ok, commit: process.env.CAPSULE_COMMIT }))
    : path === "/__capsule/seed" ? seed(req, res) : proxy(req, res);
  handled.catch((error) => (res.headersSent ? res.destroy() : send(res, 502, { error: error.message })));
}).listen(8080, "0.0.0.0", () => console.log(`capsule supervisor on :8080 (${replay ? "replay" : "proxy only"})`));

for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, async () => {
  child.kill();
  await bug.after?.();
  process.exit(0);
});
