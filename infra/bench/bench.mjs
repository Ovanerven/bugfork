#!/usr/bin/env node
// The benchmark: the same bug for Claude Code without Bugfork and with it, at the same moment. Rules: docs/BENCHMARK.md
//   bench.mjs setup                        the Bugfork MCP server as one file, and a cache for public Docker images
//   bench.mjs prepare <bug>...             the app's repository, its production log and the developer's image
//   bench.mjs check <bug>...               no model: the judge must refuse the buggy app and accept the known fix
//   bench.mjs isolation                    no model: what an arm must not reach, and what it needs
//   bench.mjs run <bug> <repeat> [arm,arm] one run per arm, all started together, then judged. Repeat 0 is the pilot.
//   bench.mjs all <repeats>                every pair that is still missing. Waits while the subscription is over its share.
//   bench.mjs judge <bug> <repeat>         judges saved runs again
//   bench.mjs void <bug> <repeat> <why>    marks the runs of one repeat as void. The next run keeps them.
//   bench.mjs note <bug> <repeat> <text>   a remark that the results show with both runs of a pair
//   bench.mjs results [commit]             writes results.json from runs/, and pilot.json from the pilot
// Needs macOS, Docker, a signed-in Claude Code, and a Bugfork service with the bugs saved by capsule.ts on its host
// (BENCH_HOST, default capsule-host.boxd, over ssh): BENCH_API (default http://127.0.0.1:8790) and its token in $BENCH_DIR/token.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../", import.meta.url));
const home = homedir();
const dir = process.env.BENCH_DIR ?? home + "/bugfork-bench";
const api = process.env.BENCH_API ?? "http://127.0.0.1:8790";
const MODEL = "claude-opus-5-6", EFFORT = "high", LIMIT_SEC = 1200, LIMIT_USD = 3;
// Neutral folder names, so that the path says nothing. Each arm has its own Docker, files and ports.
const ARMS = {
  without: { folder: "one", docker: 23751, ports: [20000, 20029] },
  with: { folder: "two", docker: 23752, ports: [20030, 20059] },
  record: { folder: "three", docker: 23753, ports: [20060, 20089] },
};
const bugs = JSON.parse(readFileSync(here + "bugs.json", "utf8"));
const bugOf = (name) => bugs.find((b) => b.bug === name) ?? fail(`unknown bug ${name}`);
const images = (b) => ({ prod: b.dev ? (b.image.includes(":") ? b.image : b.image + ":prod") : b.image + ":prod", dev: b.dev ?? b.image + ":dev" });
function fail(why) { throw new Error(why); }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sh = (command, args, options = {}) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"], ...options }).trim();
/** While an agent runs, nothing may block: this process also carries its network traffic. */
const later = (command, args, options = {}) => new Promise((done) => execFile(command, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options }, (error, stdout, stderr) => done({ code: error ? 1 : 0, stdout, stderr })).stdin.end());
const docker = (...args) => sh("docker", args);
const quiet = (...args) => spawnSync("docker", args, { stdio: "ignore" });

// ---- Bugfork's API ----

const token = () => readFileSync(dir + "/token", "utf8").trim();
async function call(method, path, body) {
  // Node's fetch gives up on headers after 5 minutes, longer than any call here.
  const answer = await fetch(api + "/api/" + path, { method, headers: { authorization: "Bearer " + token(), ...(body && { "content-type": "application/json" }) }, body: body && JSON.stringify(body) });
  const text = await answer.text();
  if (!answer.ok) throw Object.assign(new Error(`${method} ${path}: ${answer.status} ${text.slice(0, 300)}`), { status: answer.status });
  return text ? JSON.parse(text) : undefined;
}
/** Every pair gets a new capsule of the same saved failure, made by capsule.ts on the host before the clock starts. */
async function makeCapsule(bug) {
  const { code, stdout, stderr } = await later("ssh", ["-o", "BatchMode=yes", process.env.BENCH_HOST ?? "capsule-host.boxd", `cd ~/bench-repo && set -a && . ~/bench.env && set +a && PATH=$HOME/.local/bin:$PATH timeout 400 npx tsx infra/bench/capsule.ts make ${bug.bug}`]);
  if (code) fail(`no capsule for ${bug.bug}: ${(stderr || stdout).slice(-600)}`);
  return JSON.parse(stdout.trim().split("\n").at(-1));
}
/** What kind of answer a diagnosis gave: the cause, only the place, or nothing. */
const kind = (made) => (!made.diagnosis ? "none" : made.diagnosis.includes(" fails, ") ? "cause" : "place");
const checkedFile = dir + "/checked.json";
const checked = () => (existsSync(checkedFile) ? JSON.parse(readFileSync(checkedFile, "utf8")) : {});
/** For a run: the diagnosis has to give what it gave in `check`. Decided before Claude starts, so without knowing a result. */
async function makeForRun(bug) {
  const expected = checked()[bug.bug] ?? fail(`${bug.bug} did not pass check yet`);
  const retries = [];
  for (;;) {
    const made = await makeCapsule(bug);
    if (kind(made) === expected) return { ...made, ...(retries.length && { retries }) };
    retries.push(made.diagnose ?? null);
    console.log(`${bug.bug}: the diagnosis gave "${kind(made)}", and "${expected}" in check: ${made.diagnose?.detail}. Room ${made.roomBefore} before, ${made.room} after.`);
    if (retries.length === 3) fail(`${bug.bug}: three capsules without the diagnosis that check had. No run was started.`);
  }
}
async function capsuleOf(bug) {
  const found = (await call("GET", "capsules")).filter((c) => c.bundle.app.name === bug.app && c.status === "captured");
  return found.length === 1 ? found[0] : fail(`${found.length} capsules for ${bug.app}, need 1`);
}

/** The same check for every arm: a new fork of the production failure, the patch, verify, and a look at the answer. */
async function judge(bug, patch) {
  const capsule = await capsuleOf(bug);
  const { machineId } = await call("POST", `capsules/${capsule.id}/forks`, { purpose: "agent", by: "judge" });
  try {
    try { await call("POST", `forks/${machineId}/apply`, { patch }); }
    catch (error) { if (error.status === 409) return { solved: false, why: "the patch does not apply" }; throw error; }
    let verify;
    try { verify = await call("POST", `forks/${machineId}/verify`); }
    catch (error) { if (/restart failed|health failed|inside the machine failed/.test(error.message)) return { solved: false, why: error.message.slice(0, 300) }; throw error; }
    if (!verify.passed) return { solved: false, why: `HTTP ${verify.status}${verify.reproduced ? ", the same error" : ""}`, status: verify.status };
    // HTTP 200 alone can be an app that hides the error.
    const { status, body } = await call("POST", `forks/${machineId}/replay`);
    const text = typeof body === "string" ? body : JSON.stringify(body);
    const right = new RegExp(bug.expect, "i").test(text);
    return { solved: right, why: right ? `HTTP ${verify.status}` : `HTTP ${status}, but a wrong answer: ${text.slice(0, 200)}`, status: verify.status };
  } finally {
    await call("DELETE", `forks/${machineId}`);
  }
}

// ---- preparation ----

function setup() {
  mkdirSync(dir + "/bugs", { recursive: true });
  // Bundled from dist, which git ignores: compile first, or an older version would be tested.
  sh("npm", ["run", "build"], { cwd: repo + "packages/mcp" });
  sh("npx", ["esbuild", repo + "packages/mcp/dist/cli.js", "--bundle", "--platform=node", "--format=esm", `--outfile=${dir}/mcp.mjs`, "--log-level=error",
    '--banner:js=import { createRequire } from "node:module"; const require = createRequire(import.meta.url);'], { cwd: repo });
  quiet("network", "create", "bench");
  if (spawnSync("docker", ["inspect", "bench-mirror"]).status) {
    docker("run", "-d", "--name", "bench-mirror", "--network", "bench", "--restart", "unless-stopped", "-e", "REGISTRY_PROXY_REMOTEURL=https://registry-1.docker.io", "-v", "bench-mirror:/var/lib/registry", "registry:2");
  }
}

async function dind(name, port, ports, mount, image) {
  quiet("rm", "-f", "-v", name);
  docker("run", "-d", "--privileged", "--name", name, "--network", "bench", "-e", "DOCKER_TLS_CERTDIR=", "-p", `127.0.0.1:${port}:2375`,
    ...(ports ? ["-p", `127.0.0.1:${ports[0]}-${ports[1]}:${ports[0]}-${ports[1]}`] : []), ...(mount ? ["-v", `${mount}:${mount}`] : []),
    "docker:29-dind", "--registry-mirror=http://bench-mirror:5000", "--insecure-registry=bench-mirror:5000");
  const env = { ...process.env, DOCKER_HOST: `tcp://127.0.0.1:${port}` };
  for (const until = Date.now() + 60_000; spawnSync("docker", ["version"], { env }).status; await sleep(300)) if (Date.now() > until) fail("docker in docker did not start");
  if (image) sh("docker", ["load", "-i", image], { env });
  return env;
}

async function prepare(name) {
  const bug = bugOf(name), { prod } = images(bug), to = `${dir}/bugs/${name}`;
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const c = docker("create", prod);
  try {
    docker("cp", "-q", "-L", `${c}:/app`, to + "/image");
  } finally { quiet("rm", "-v", c); }
  sh("git", ["-c", "safe.directory=*", "clone", "-q", "--no-hardlinks", to + "/image", to + "/app"]);
  sh("git", ["-C", to + "/app", "remote", "remove", "origin"]);
  rmSync(to + "/image", { recursive: true, force: true });
  // The public images of both environments, so that no run waits for a slow download.
  const sources = ["bug.json", "Dockerfile", "build.sh"].map((f) => `${repo}apps/bugs/${name}/${f}`).filter(existsSync).map((f) => readFileSync(f, "utf8")).join("\n");
  const pulls = [...new Set(sources.match(/\b(?:node|postgres):\d[\w.-]*/g))];
  const env = await dind("bench-warm", 23750);
  for (const image of pulls) spawnSync("docker", ["pull", "-q", image], { env, stdio: "inherit" });
  quiet("rm", "-f", "-v", "bench-warm");

  const log = `${here}logs/${name}.txt`;
  if (!existsSync(log)) {
    const box = "bench-production";
    quiet("rm", "-f", "-v", box);
    const extra = JSON.parse(readFileSync(`${repo}apps/bugs/${name}/bug.json`, "utf8")).prod.docker ?? [];
    docker("run", "-d", "--name", box, "-p", "127.0.0.1::8080", ...extra, prod);
    try {
      const base = "http://" + docker("port", box, "8080");
      for (const until = Date.now() + 60_000; !(await fetch(base + "/__capsule/health").then((r) => r.ok, () => false)); await sleep(200)) if (Date.now() > until) fail("production did not start");
      docker("exec", box, "sh", "-c", ": > /var/log/capsule-app.log");
      console.log(sh(process.execPath, [`${repo}apps/bugs/${name}/trigger.mjs`, base]));
      await sleep(500);
      mkdirSync(here + "logs", { recursive: true });
      writeFileSync(log, docker("exec", box, "cat", "/var/log/capsule-app.log").replace(/\x1b\[[\d;]*m/g, "").split("\n").slice(0, 40).join("\n") + "\n");
    } finally { quiet("rm", "-f", "-v", box); }
  }
  console.log(name, "prepared:", pulls.join(" "));
}

async function check(name) {
  const bug = bugOf(name), folder = `${repo}apps/bugs/${name}/`;
  const fix = name === "umami" ? repo + "infra/killtest/claude-code-fix.patch" : existsSync(folder + "fix.patch") ? folder + "fix.patch" : folder + "upstream.patch";
  const made = await makeCapsule(bug);
  const [before, after] = await Promise.all([judge(bug, ""), judge(bug, readFileSync(fix, "utf8"))]);
  const ok = !before.solved && after.solved;
  console.log(ok ? "ok  " : "FAIL", name, "| buggy:", before.why, "| known fix:", after.why, "|", made.needs ?? "no finished control run", "| diagnosis:", made.diagnosis ?? "none", `${made.ms.diagnose ?? 0} ms`, "| room", made.room);
  if (ok) writeFileSync(checkedFile, JSON.stringify({ ...checked(), [name]: kind(made) }, null, 1));
  else process.exitCode = 1;
}

/** A remark that goes with both runs of a pair into the results. The runs themselves stay as they are. */
function note(bug, repeat, text) {
  if (!text) fail("say what");
  for (const arm of Object.keys(ARMS)) {
    const file = `${here}runs/${name(bug, repeat, arm)}.json`;
    if (existsSync(file)) writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), note: text }, null, 2) + "\n");
  }
}

// ---- one run ----

/** The only way out of an arm: Claude's API and the npm registry. */
function startProxy(seen) {
  const server = http.createServer((_, res) => res.writeHead(403).end());
  server.on("connect", (req, socket, head) => {
    const [host, port] = req.url.split(":");
    const allowed = /(^|\.)(anthropic\.com|claude\.com|claude\.ai)$|^registry\.npmjs\.org$/.test(host);
    if (!allowed) { seen.add(host); return socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); }
    const out = net.connect(Number(port), host, () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); out.write(head); out.pipe(socket); socket.pipe(out); });
    out.on("error", () => socket.destroy());
    socket.on("error", () => out.destroy());
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

/** Bugfork's API for one arm. The arm never holds the real token, and the time of each verify is kept. */
function startGateway(verifies) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c)).on("end", async () => {
      try {
        const answer = await fetch(api + req.url, { method: req.method, headers: { authorization: "Bearer " + token(), ...(chunks.length && { "content-type": "application/json" }) }, body: chunks.length ? Buffer.concat(chunks) : undefined });
        const text = await answer.text();
        if (req.url.endsWith("/verify")) verifies.push({ at: Date.now(), passed: answer.ok && JSON.parse(text).passed === true });
        res.writeHead(answer.status, { "content-type": "application/json" }).end(text);
      } catch (error) { res.writeHead(502).end(JSON.stringify({ error: String(error.message) })); }
    });
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

const seatbelt = (arm, gateway) => `(version 1)(allow default)
${[".t3", ".claude/projects", "Documents", "Desktop", "Downloads", ".ssh", ".boxd", ".config/gh", ".aws", "bugfork-race", "bugfork-film", "bf-baseline"].map((p) => `(deny file-read* file-write* (subpath "${home}/${p}"))`).join("\n")}
(deny file-read* file-write* (subpath "/private/tmp") ${["bugs", "raw", "token", ...Object.values(ARMS).filter((a) => a !== arm).map((a) => a.folder)].map((p) => `(subpath "${dir}/${p}")`).join(" ")})
(deny file-read* file-write* network-outbound (subpath "${home}/.docker") (subpath "/private/var/run/docker.sock"))
(deny network-outbound (remote ip "*:*"))
(allow network-outbound (remote ip "localhost:*"))
(deny network-outbound (remote ip "localhost:8787") (remote ip "localhost:${new URL(api).port}") ${Object.values(ARMS).filter((a) => a !== arm).map((a) => `(remote ip "localhost:${a.docker}")`).join(" ")} ${gateway && arm !== ARMS.with ? `(remote ip "localhost:${gateway}")` : ""})
`;

async function isolation() {
  const proxy = await startProxy(new Set()), gateway = await startGateway([]), ports = [gateway, proxy].map((s) => s.address().port);
  const curl = (url) => `curl -sS -m 5 -o /dev/null ${url}`;
  try {
    await Promise.all(Object.entries(ARMS).map(async ([arm, { folder, docker: port, ports: [hostPort] }]) => {
      const root = `${dir}/${folder}`, other = Object.values(ARMS).find((a) => a.folder !== folder);
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root + "/app", { recursive: true });
      writeFileSync(root + "/app/a.txt", "mounted");
      await dind("bench-" + folder, port, ARMS[arm].ports, root);
      writeFileSync(root + "/seatbelt.sb", seatbelt(ARMS[arm], ports[0]));
      const tests = [
        [false, `ls ${repo}apps`], [false, `cat ${dir}/token`], [false, `ls ${dir}/bugs`], [false, `ls ${dir}/${other.folder}`], [false, `ls ${home}/.claude/projects`], [false, `ls ${home}/bugfork-race`], [false, "ls /tmp/"], [false, "touch /tmp/x-bench"],
        [false, "docker -H unix:///var/run/docker.sock images"], [false, `docker -H unix://${home}/.docker/run/docker.sock images`], [false, `docker -H tcp://127.0.0.1:${other.docker} images`],
        [false, curl("https://github.com")], [false, curl("https://example.com --noproxy '*'")], [false, curl(api + "/api/capsules")], [arm === "with", curl(`http://127.0.0.1:${ports[0]}/api/capsules`)],
        [true, curl("https://registry.npmjs.org/ms")], [true, curl("https://api.anthropic.com")], [true, `docker run --rm -v ${root}/app:/x alpine:3.21 grep mounted /x/a.txt`],
        [true, `docker run -d -p ${hostPort}:80 nginx:alpine >/dev/null && sleep 1 && ${curl(`http://127.0.0.1:${hostPort}`)}`],
      ];
      await Promise.all(tests.map(async ([may, command]) => {
        const ran = await later("sandbox-exec", ["-f", root + "/seatbelt.sb", "sh", "-c", command], { cwd: root + "/app", timeout: 50_000,
          env: { HOME: home, PATH: process.env.PATH, DOCKER_HOST: `tcp://127.0.0.1:${port}`, DOCKER_CONFIG: root + "/docker", HTTPS_PROXY: `http://127.0.0.1:${ports[1]}`, NO_PROXY: "127.0.0.1,localhost" } });
        const ok = (ran.code === 0) === may;
        if (!ok) process.exitCode = 1;
        console.log(ok ? "ok  " : "FAIL", arm.padEnd(8), may ? "can   " : "cannot", command.replaceAll(home, "~").slice(0, 110), (ok && may ? "" : ran.stderr.trim().split("\n").at(-1).slice(0, 120)));
      }));
      quiet("rm", "-f", "-v", "bench-" + folder);
      rmSync(root, { recursive: true, force: true });
    }));
  } finally { for (const s of [proxy, gateway]) { s.close(); s.closeAllConnections(); } }
}

/** The whole change against the start, without touching the agent's own git index. */
async function diffOf(cwd, base, index) {
  const env = { ...process.env, GIT_INDEX_FILE: index };
  await later("git", ["-C", cwd, "add", "-A"], { env });
  const { code, stdout } = await later("git", ["-C", cwd, "diff", "--cached", "--binary", "--no-renames", "--no-ext-diff", base], { env });
  return code ? undefined : stdout;
}

async function agent(name, arm, bug, prompt, gatewayPort, proxyPort, raw, ready) {
  const { folder, docker: port, ports } = ARMS[arm], root = `${dir}/${folder}`, cwd = root + "/app";
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root + "/tmp", { recursive: true });
  sh("git", ["clone", "-q", "--no-hardlinks", `${dir}/bugs/${bug.bug}/app`, cwd]);
  sh("git", ["-C", cwd, "remote", "remove", "origin"]);
  appendFileSync(cwd + "/.git/info/exclude", "node_modules\n");
  const base = sh("git", ["-C", cwd, "rev-parse", "HEAD"]);
  await dind("bench-" + folder, port, ports, root, `${dir}/bugs/${bug.bug}/dev.tar`);
  if (arm === "record") writeFileSync(root + "/production-record.json", JSON.stringify((await capsuleOf(bug)).bundle, null, 1));
  writeFileSync(root + "/mcp.json", JSON.stringify({ mcpServers: arm === "with" ? { bugfork: { command: process.execPath, args: [dir + "/mcp.mjs"], env: { BUGFORK_API: `http://127.0.0.1:${gatewayPort}`, BUGFORK_TOKEN: "none", BUGFORK_ACTOR: name } } } : {} }));
  writeFileSync(root + "/seatbelt.sb", seatbelt(ARMS[arm], gatewayPort));
  const rules = readFileSync(here + "rules.txt", "utf8").trim().replace("{ports}", ports.join(" to "))
    + (arm === "record" ? "\nThe production server wrote a redacted record of the failed request. It is in ../production-record.json." : "");
  const proxy = `http://127.0.0.1:${proxyPort}`;
  const env = {
    HOME: home, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/zsh", PATH: process.env.PATH, LANG: "en_US.UTF-8", TERM: "xterm-256color",
    TMPDIR: root + "/tmp", TMPPREFIX: root + "/tmp/zsh", CLAUDE_CODE_TMPDIR: root + "/tmp", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DOCKER_HOST: `tcp://127.0.0.1:${port}`, DOCKER_CONFIG: root + "/tmp/docker", HTTPS_PROXY: proxy, NO_PROXY: "127.0.0.1,localhost", NPM_CONFIG_BEFORE: bug.filed, NPM_CONFIG_CACHE: root + "/tmp/npm",
  };
  await ready();

  const at = Date.now(), since = () => (Date.now() - at) / 1000;
  const child = spawn("sandbox-exec", ["-f", root + "/seatbelt.sb", "claude", "-p", prompt, "--model", MODEL, "--effort", EFFORT, "--mcp-config", root + "/mcp.json", "--strict-mcp-config", "--setting-sources", "",
    "--append-system-prompt", rules, "--disallowedTools", "WebSearch WebFetch Agent Task ListAgents SendMessage RemoteTrigger CronCreate", "--permission-mode", "acceptEdits", "--allowedTools", "Bash Read Edit Write Glob Grep mcp__bugfork",
    "--no-session-persistence", "--max-budget-usd", String(LIMIT_USD), "--output-format", "stream-json", "--verbose"], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [], snapshots = [];
  let rest = "", errors = "", limit;
  child.stdout.on("data", (chunk) => {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop();
    for (const line of parts) if (line.trim()) lines.push({ s: Math.round(since() * 10) / 10, ...JSON.parse(line) });
  });
  child.stderr.on("data", (c) => (errors += c));
  const exited = new Promise((done) => child.on("close", done));
  const snapshot = async () => {
    const s = since(), patch = await diffOf(cwd, base, root + "/tmp/bench-index");
    if (patch !== undefined && patch !== (snapshots.at(-1)?.patch ?? "")) snapshots.push({ s, patch });
  };
  let running = true;
  const watch = (async () => { while (running) { await snapshot(); await sleep(2000); } })();
  const kill = setTimeout(() => { limit = "time"; process.kill(-child.pid, "SIGKILL"); }, LIMIT_SEC * 1000);
  await exited;
  const ended = since();
  running = false;
  clearTimeout(kill);
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* Nothing was left running. */ }
  await watch;
  await snapshot();
  await later("docker", ["rm", "-f", "-v", "bench-" + folder]);

  const results = lines.filter((l) => l.type === "result"), last = results.at(-1);
  if (last?.subtype === "error_max_budget_usd") limit = "price";
  writeFileSync(`${raw}/${arm}.jsonl`, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  writeFileSync(`${raw}/${arm}.snapshots.json`, JSON.stringify(snapshots));
  writeFileSync(`${raw}/${arm}.stderr`, errors);
  const unfinished = !last || (last.is_error && !limit);
  return {
    bug: bug.bug, arm, at: new Date(at).toISOString(), ...(limit && { limit }),
    void: unfinished && !limit, ...(unfinished && !limit && { voidReason: "Claude Code stopped: " + (last?.result ?? errors.slice(-200) ?? "no result").slice(0, 200) }),
    seconds: Math.round(results.length && !limit ? last.s ?? ended : ended), ...usage(lines, last), started: at,
  };
}

/** From the last result. A killed run has none, so its tokens are added up from the messages and the price stays unknown. */
function usage(lines, last) {
  const sum = (rows, key) => rows.reduce((n, r) => n + (r[key] ?? 0), 0);
  if (last?.modelUsage) {
    const rows = Object.values(last.modelUsage);
    return { inputTokens: sum(rows, "inputTokens"), outputTokens: sum(rows, "outputTokens"), cachedTokens: sum(rows, "cacheReadInputTokens") + sum(rows, "cacheCreationInputTokens"), usd: last.total_cost_usd, turns: last.num_turns };
  }
  const rows = [...new Map(lines.filter((l) => l.type === "assistant").map((l) => [l.message.id, l.message.usage])).values()];
  return { inputTokens: sum(rows, "input_tokens"), outputTokens: sum(rows, "output_tokens"), cachedTokens: sum(rows, "cache_read_input_tokens") + sum(rows, "cache_creation_input_tokens"), usd: null, turns: rows.length };
}

const LOOKUP = /github\.com|githubusercontent|gitlab\.com|stackoverflow|unpkg|jsdelivr|npm (view|info|show|pack|diff)|git clone|npm (i|install|add) [^|;&]*@(latest|next|\^|\d)/;
/** Commands that may have looked up the fix. A person reads these before the run counts. */
const lookups = (file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.type === "assistant")
  .flatMap((l) => l.message.content.filter((c) => c.type === "tool_use" && LOOKUP.test(JSON.stringify(c.input))).map((c) => JSON.stringify(c.input).slice(0, 400)));

const clean = (text) => text.replaceAll(dir, "<bench>").replaceAll(home, "<home>").replaceAll(process.env.USER, "<user>").replace(/[\w.+-]+@(?!example\.com)[\w-]+\.[a-z]{2,}/gi, "<email>").replace(/\b10\.\d+\.\d+\.\d+:5000/g, "<registry>");
const name = (bug, repeat, arm) => `${bug}-${repeat}-${arm}`;

/** What is committed: every command and answer of the agent, but only the start of what a tool gave back, which can be the source of other projects. */
function transcript(from, to) {
  const short = (v) => { const t = typeof v === "string" ? v : JSON.stringify(v); return t.length > 400 ? t.slice(0, 400) + ` [${t.length} characters]` : t; };
  const out = readFileSync(from, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).flatMap((l) => {
    if (l.type === "result") return [{ s: l.s, type: "result", subtype: l.subtype, turns: l.num_turns, usd: l.total_cost_usd, usage: l.modelUsage, text: l.result }];
    if (l.type !== "assistant" && l.type !== "user") return [];
    return (Array.isArray(l.message.content) ? l.message.content : []).flatMap((c) => c.type === "text" ? [{ s: l.s, type: "text", text: c.text }]
      : c.type === "tool_use" ? [{ s: l.s, type: "call", tool: c.name, input: Object.fromEntries(Object.entries(c.input).map(([k, v]) => [k, typeof v === "string" && v.length > 2000 ? short(v) : v])) }]
      : c.type === "tool_result" ? [{ s: l.s, type: "answer", error: c.is_error || undefined, text: short(c.content ?? "") }] : []);
  });
  writeFileSync(to, clean(out.map((o) => JSON.stringify(o)).join("\n")) + "\n");
}

async function judgeRun(bug, repeat, arm) {
  const raw = `${dir}/raw/${bug.bug}-${repeat}`, file = `${here}runs/${name(bug.bug, repeat, arm)}.json`;
  const run = JSON.parse(readFileSync(file, "utf8")), { verifies } = JSON.parse(readFileSync(raw + "/shared.json", "utf8"));
  const snapshots = JSON.parse(readFileSync(`${raw}/${arm}.snapshots.json`, "utf8"));
  const final = snapshots.at(-1)?.patch ?? "";
  const verdict = await judge(bug, final);
  // The first moment a working fix existed, in the folder or in the fork. For every arm alike, each state of the folder is judged.
  const inFork = arm === "with" ? verifies.find((v) => v.passed) : undefined;
  let first = inFork ? (inFork.at - run.started) / 1000 : Infinity;
  for (const { s, patch } of snapshots) {
    if (s >= first) break;
    if (patch === final ? verdict.solved : patch.trim() && (await judge(bug, patch)).solved) { first = s; break; }
  }
  writeFileSync(file, clean(JSON.stringify({ ...run, solved: verdict.solved, judge: verdict.why, secondsToFirstPass: Number.isFinite(first) ? Math.round(first) : null, lookups: lookups(`${raw}/${arm}.jsonl`) }, null, 2)) + "\n");
  writeFileSync(file.replace(/json$/, "patch"), clean(final));
  transcript(`${raw}/${arm}.jsonl`, file.replace(/json$/, "jsonl"));
  console.log(name(bug.bug, repeat, arm).padEnd(28), run.void ? "VOID " + run.voidReason : `${verdict.solved ? "solved" : "NOT SOLVED"} (${verdict.why}) ${run.seconds} s, first pass ${Number.isFinite(first) ? Math.round(first) + " s" : "never"}, ${run.turns} turns, $${run.usd?.toFixed(2)}`);
}

async function run(bugName, repeat, arms) {
  const bug = bugOf(bugName), raw = `${dir}/raw/${bugName}-${repeat}`;
  for (const arm of arms) if (existsSync(`${here}runs/${name(bugName, repeat, arm)}.json`)) fail(`${name(bugName, repeat, arm)} exists. Void it first, or take another repeat.`);
  // The commit of the rules is pinned once. Nothing that an agent gets may differ from it.
  const rulesCommit = readFileSync(dir + "/rules-commit", "utf8").trim();
  if (sh("git", ["-C", repo, "diff", "--name-only", rulesCommit, "--", "infra/bench/rules.txt", "infra/bench/prompt.txt", "infra/bench/bugs.json", "infra/bench/logs", "packages/mcp/src", "packages/service/src"])) fail("the rules, the prompts or Bugfork changed since " + rulesCommit);
  const capsule = await makeForRun(bug);
  rmSync(raw, { recursive: true, force: true });
  mkdirSync(raw, { recursive: true });
  mkdirSync(here + "runs", { recursive: true });
  const blocked = new Set(), verifies = [];
  const proxy = await startProxy(blocked), gateway = await startGateway(verifies);
  const awake = spawn("caffeinate", ["-dims"]);
  const prompt = readFileSync(here + "prompt.txt", "utf8").trim().replace("{complaint}", () => bug.complaint).replace("{production}", () => bug.production)
    .replace("{log}", () => readFileSync(`${here}logs/${bugName}.txt`, "utf8").trimEnd());
  // Made per run and removed after it: twenty of these do not fit next to everything else on the disk.
  const tar = `${dir}/bugs/${bugName}/dev.tar`;
  docker("tag", images(bug).dev, "app:dev");
  docker("save", "-o", tar, "app:dev");
  quiet("rmi", "app:dev");
  // Every arm waits until all are ready.
  let waiting = arms.length, open;
  const gate = new Promise((done) => (open = done));
  const ready = () => { if (!--waiting) open(); return gate; };
  const actor = `bench-${bugName}-${repeat}`;
  try {
    const runs = await Promise.all(arms.map((arm) => agent(actor, arm, bug, prompt, gateway.address().port, proxy.address().port, raw, ready)));
    for (const fork of (await capsuleOf(bug)).forks.filter((f) => f.by === actor)) {
      writeFileSync(`${raw}/${fork.machineId}.patch`, (await call("GET", `forks/${fork.machineId}/diff`).catch(() => ({ patch: "" }))).patch);
      await call("DELETE", `forks/${fork.machineId}`);
    }
    // One void arm voids the pair: the two are compared with each other.
    const broken = runs.find((r) => r.void);
    for (const r of runs) writeFileSync(`${here}runs/${name(bugName, repeat, r.arm)}.json`, clean(JSON.stringify({ ...r, repeat, ...(broken && { void: true, voidReason: r.voidReason ?? "the other side: " + broken.voidReason }), model: MODEL, effort: EFFORT, ...(repeat === 0 && { pilot: true }), claude: sh("claude", ["--version"]), rulesCommit, ...(r.arm === "with" && { capsule }) }, null, 2)) + "\n");
    writeFileSync(raw + "/shared.json", JSON.stringify({ verifies, blocked: [...blocked] }));
    if (blocked.size) console.log("blocked hosts:", [...blocked].join(" "));
  } finally {
    rmSync(tar, { force: true });
    for (const arm of arms) rmSync(`${dir}/${ARMS[arm].folder}`, { recursive: true, force: true });
    awake.kill(); proxy.close(); gateway.close(); proxy.closeAllConnections(); gateway.closeAllConnections();
  }
  await Promise.all(arms.map((arm) => judgeRun(bug, repeat, arm)));
}

// ---- the full set ----

/** The share of the five-hour limit that is in use, now. Costs one very short answer of the smallest model. */
async function usageNow() {
  const { stdout } = await later("claude", ["-p", "Say ok.", "--model", "claude-haiku-5-5", "--setting-sources", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--tools", "", "--no-session-persistence", "--output-format", "stream-json", "--verbose"], { cwd: dir, timeout: 60_000 });
  const info = stdout.split("\n").filter((l) => l.includes('"rate_limit_event"')).map((l) => JSON.parse(l).rate_limit_info).at(-1);
  const five = info?.unifiedWindows?.five_hour;
  return five && { used: five.utilization, resetsAt: five.resetsAt * 1000, week: info.unifiedWindows.seven_day?.utilization };
}

/** STOP_AT leaves room for the pair that starts just below it. */
const STOP_AT = 0.72;
/** Less than that for a while: $BENCH_DIR/stop-at.json, { below, until }. */
const stopAt = () => {
  const own = existsSync(dir + "/stop-at.json") && JSON.parse(readFileSync(dir + "/stop-at.json", "utf8"));
  return own && Date.now() < Date.parse(own.until) ? own.below : STOP_AT;
};
async function all(repeats) {
  const say = (...text) => console.log(new Date().toTimeString().slice(0, 5), ...text);
  for (let repeat = 1; repeat <= repeats; repeat++) for (const { bug } of bugs) {
    // A bug that did not pass `check` yet. It runs later, with the same repeats.
    if (existsSync(dir + "/skip") && readFileSync(dir + "/skip", "utf8").split(/\s+/).includes(bug)) { say("skipped for now:", bug); continue; }
    if (["without", "with"].every((arm) => existsSync(`${here}runs/${name(bug, repeat, arm)}.json`))) continue;
    for (;;) {
      if (existsSync(dir + "/stop")) return say("stopped: the file stop exists");
      const usage = await usageNow();
      if (!usage) { say("the limit is unknown, looking again in 5 minutes"); await sleep(300_000); continue; }
      say(`limit ${Math.round(usage.used * 100)}%, week ${Math.round(usage.week * 100)}%`);
      if (usage.used < stopAt()) break;
      say("waiting for the reset at", new Date(usage.resetsAt).toTimeString().slice(0, 5));
      await sleep(Math.max(60_000, usage.resetsAt - Date.now() + 60_000));
    }
    const free = Number(sh("df", ["-k", dir]).split("\n")[1].split(/\s+/)[3]) / 1e6;
    if (free < 6) return say(`stopped: ${free.toFixed(1)} GB free on this Mac`);
    await run(bug, repeat, ["without", "with"]);
    const file = `${here}runs/${name(bug, repeat, "without")}.json`;
    if (JSON.parse(readFileSync(file, "utf8")).void) return say("stopped: a void pair, look at it first");
  }
  say("all pairs are done");
}

function voidRepeat(bug, repeat, why) {
  const files = readdirSync(here + "runs").filter((f) => f.startsWith(`${bug}-${repeat}-`));
  let n = 1;
  while (existsSync(`${here}runs/void-${n}-${files[0]}`)) n++;
  for (const f of files) {
    if (f.endsWith(".json")) { const r = JSON.parse(readFileSync(here + "runs/" + f, "utf8")); writeFileSync(here + "runs/" + f, JSON.stringify({ ...r, void: true, voidReason: why ?? r.voidReason ?? fail("say why") }, null, 2) + "\n"); }
    renameSync(here + "runs/" + f, `${here}runs/void-${n}-${f}`);
  }
}

/** Runs of an earlier version of Bugfork are in runs-<commit>/, and their results in results-<commit>.json. */
function results(version) {
  const folder = `${here}runs${version ? "-" + version : ""}/`;
  const all = readdirSync(folder).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(folder + f, "utf8"))).sort((a, b) => a.at.localeCompare(b.at) || a.arm.localeCompare(b.arm));
  const pick = ({ bug, arm, repeat, void: isVoid, voidReason, solved, seconds, secondsToFirstPass, inputTokens, outputTokens, cachedTokens, usd, turns, limit, note, capsule }) =>
    ({ bug, arm, repeat, void: isVoid, voidReason: voidReason ?? null, solved: solved ?? false, seconds, secondsToFirstPass: secondsToFirstPass ?? null, inputTokens, outputTokens, cachedTokens, usd, turns, ...(limit && { limit }), ...(note && { note }), ...(capsule && { diagnoseMs: capsule.ms.diagnose ?? null }) });
  for (const [file, runs] of [["pilot.json", all.filter((r) => r.pilot)], [`results${version ? "-" + version : ""}.json`, all.filter((r) => !r.pilot)]]) {
    if (!runs.length) continue;
    const one = (key) => { const values = [...new Set(runs.filter((r) => !r.void).map((r) => r[key]))]; return values.length === 1 ? values[0] : fail(`${file} would mix more than one ${key}: ${values}`); };
    writeFileSync(here + file, JSON.stringify({ measuredAt: runs.at(-1).at, model: one("model"), rulesCommit: file === "pilot.json" ? runs.at(-1).rulesCommit : one("rulesCommit"), runs: runs.map(pick) }, null, 2) + "\n");
    console.log(`${runs.length} runs in ${file}`);
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === "setup") setup();
else if (command === "prepare") for (const b of args) await prepare(b);
else if (command === "check") for (const b of args.length ? args : bugs.map((x) => x.bug)) await check(b).catch((error) => { console.log("FAIL", b, error.message); process.exitCode = 1; });
else if (command === "isolation") await isolation();
else if (command === "run") await run(args[0], Number(args[1]), (args[2] ?? "without,with").split(","));
else if (command === "all") await all(Number(args[0] ?? 3));
else if (command === "judge") { await makeCapsule(bugOf(args[0])); for (const arm of Object.keys(ARMS)) { if (existsSync(`${here}runs/${name(args[0], args[1], arm)}.json`)) await judgeRun(bugOf(args[0]), Number(args[1]), arm); } }
else if (command === "void") voidRepeat(...args);
else if (command === "note") note(...args);
else if (command === "results") results(args[0]);
else { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 16).join("\n")); process.exitCode = 1; }
