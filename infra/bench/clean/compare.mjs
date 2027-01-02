// node infra/bench/clean/compare.mjs <bug>...: the cleaned copy answers a request like the original does, and it still fails in
// production's conditions. Writes the log of that failure to logs/<bug>.txt. Needs clean-<bug>:prod for a bug with another base image.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url)), repo = here + "../../../";
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const bugs = JSON.parse(readFileSync(here + "../bugs.json", "utf8"));
const started = [];
const start = (...args) => { const id = docker("run", "-d", ...args); started.push(id); return id; };
const HEALTH = { payload: "/api/tasks?limit=1", "web-check": "/robots.txt", "immich-empty-album": "/api/server/ping", aurral: "/api/health", rsshub: "/healthz" };

/** What the bug's own trigger says about this container. */
async function request(bug, id) {
  const base = "http://" + docker("port", id, "8080").split("\n")[0];
  for (const until = Date.now() + 60_000; !(await fetch(base + (HEALTH[bug] ?? "/health"), { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)); await new Promise((r) => setTimeout(r, 200)))
    if (Date.now() > until) throw new Error("not healthy: " + spawnSync("docker", ["logs", "--tail", "20", id], { encoding: "utf8" }).stderr);
  const ran = spawnSync(process.execPath, [`${repo}apps/bugs/${bug}/trigger.mjs`, base], { encoding: "utf8" });
  return ran.stdout.trim() || ran.stderr.trim().slice(0, 300);
}
const P = ["-p", "127.0.0.1::8080"];
for (const bug of process.argv.slice(2)) try {
  const { dev, image } = bugs.find((b) => b.bug === bug), spec = JSON.parse(readFileSync(`${repo}apps/bugs/${bug}/bug.json`, "utf8"));
  // These fail in the developer's image too: the cause is in the requests before, the request or the rows.
  const same = JSON.stringify(spec.prod) === JSON.stringify(spec.dev);
  const [a, b] = await Promise.all([start(...P, dev ?? image + ":dev"), start(...P, `clean-${bug}:dev`)].map((id) => request(bug, id)));
  console.log(a === b ? "ok  " : "LOOK", bug, "| original:", a.replaceAll("\n", ", "), a === b ? "" : "| cleaned: " + b.replaceAll("\n", ", "));
  const env = Object.entries({ aurral: { TZ: "" } }[bug] ?? spec.prod.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  let id;
  if (["payload", "kysely-migrations"].includes(bug)) {
    const name = bug === "payload" ? "taskboard" : "deployer", db = start("-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_DB=" + name, "postgres:17.12-bookworm");
    for (let n = 0; n < 60 && spawnSync("docker", ["exec", db, "psql", "-h", "127.0.0.1", "-U", "postgres", "-d", name, "-c", "select 1"]).status; n++) await new Promise((r) => setTimeout(r, 500));
    id = start(...P, ...(bug === "payload" ? ["-e", "NODE_ENV=development"] : []), "-e", `DATABASE_URL=postgresql://postgres@${docker("inspect", "-f", "{{.NetworkSettings.Networks.bridge.IPAddress}}", db)}:5432/${name}`, `clean-${bug}:dev`);
    if (bug === "kysely-migrations") await request(bug, id);
  } else id = start(...P, ...env, `clean-${bug}:${spec.prod.node && !same && spec.prod.node !== spec.dev.node || bug === "openpgp" ? "prod" : "dev"}`);
  const said = await request(bug, id);
  const { stdout, stderr } = spawnSync("docker", ["logs", id], { encoding: "utf8" });
  const log = (stdout + stderr).replace(/\x1b\[[\d;]*m/g, "");
  console.log(/ 50[03]\b/.test(said.split("\n").at(-1)) ? "ok  " : "LOOK", bug, "| in production's conditions:", said.replaceAll("\n", ", ").slice(0, 300));
  writeFileSync(`${here}logs/${bug}.txt`, log);
} catch (error) { console.log("FAIL", bug, error.message); process.exitCode = 1; } finally { for (const id of started.splice(0)) spawnSync("docker", ["rm", "-f", "-v", id], { stdio: "ignore" }); }
