// One side of a pair, inside its own boxd machine. Runs as root, and Claude Code runs as the user dev. cloud.mjs starts it:
//   side.mjs ready   the settings on stdin as JSON. Makes the folder, proves the fresh start, prints what it checked
//   side.mjs run     Claude's login on stdin. Starts Claude Code, keeps every state of the folder, writes /root/out
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";

const HOME = "/home/dev", root = HOME + "/workspace/job", cwd = root + "/app", out = "/root/out", PROXY = 8118, GATEWAY = 7999;
const dev = { uid: 2000, gid: 2000 };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const env = (job) => ({
  HOME, USER: "dev", LOGNAME: "dev", SHELL: "/bin/bash", PATH: "/opt/node/bin:/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8", TERM: "xterm-256color",
  TMPDIR: root + "/tmp", CLAUDE_CODE_TMPDIR: root + "/tmp", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DOCKER_CONFIG: root + "/tmp/docker", HTTPS_PROXY: `http://127.0.0.1:${PROXY}`, NO_PROXY: "127.0.0.1,localhost", NPM_CONFIG_BEFORE: job.filed, NPM_CONFIG_CACHE: root + "/tmp/npm",
});
const later = (command, args, options = {}) => new Promise((done) => execFile(command, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options }, (error, stdout, stderr) => done({ code: error ? 1 : 0, stdout, stderr })).stdin.end());
/** As the user dev with its groups, so with Docker. */
const DEV = ["--reuid=2000", "--regid=2000", "--init-groups", "--"];
const stdin = () => readFileSync(0, "utf8");

/** The only way out for the agent's own programs: Claude's API and the npm registry. The same list as on the Mac. */
function startProxy(seen) {
  const server = http.createServer((_, res) => res.writeHead(403).end());
  server.on("connect", (req, socket, head) => {
    const [host, port] = req.url.split(":");
    if (!/(^|\.)(anthropic\.com|claude\.com|claude\.ai)$|^registry\.npmjs\.org$/.test(host)) { seen.add(host); return socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); }
    const to = net.connect(Number(port), host, () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); to.write(head); to.pipe(socket); socket.pipe(to); });
    to.on("error", () => socket.destroy());
    socket.on("error", () => to.destroy());
  });
  return new Promise((done) => server.listen(PROXY, "127.0.0.1", () => done(server)));
}

async function diffOf(base) {
  const own = { ...dev, env: { HOME, PATH: "/usr/bin:/bin", GIT_INDEX_FILE: HOME + "/.index" } };
  await later("git", ["-C", cwd, "add", "-A"], own);
  const { code, stdout } = await later("git", ["-C", cwd, "diff", "--cached", "--binary", "--no-renames", "--no-ext-diff", base], own);
  return code ? undefined : stdout;
}

async function ready() {
  const job = JSON.parse(stdin());
  mkdirSync(out, { recursive: true });
  const as = (script, timeout = 60_000) => later("setpriv", [...DEV, "sh", "-c", script], { cwd: existsSync(cwd) ? cwd : HOME, env: env(job), timeout });
  const files = { "mcp.json": JSON.stringify({ mcpServers: job.mcp ? { bugfork: { command: "/opt/node/bin/node", args: [HOME + "/mcp.mjs"], env: { BUGFORK_API: `http://127.0.0.1:${GATEWAY}`, BUGFORK_TOKEN: "none", BUGFORK_ACTOR: job.actor } } } : {} }) };
  for (const [name, text] of Object.entries(files)) writeFileSync(`${root}/${name}`, text);
  if (job.mcp) writeFileSync(HOME + "/mcp.mjs", job.mcp);
  writeFileSync("/root/job.json", JSON.stringify({ ...job, mcp: !!job.mcp }));

  const said = [], must = (ok, what) => { said.push((ok ? "ok   " : "FAIL ") + what); };
  const NAMES = "bugfork|/opt/capsule|capsule-restart|x-capsule|@capsule";
  const say = async (script, timeout) => { const { code, stdout, stderr } = await as(script, timeout); return code ? "error: " + stderr.slice(0, 200) : stdout.trim(); };
  must(await say("git rev-parse HEAD") === job.head, "the repository is the cleaned one");
  must((await say("git rev-list --all")).split("\n").length === 1, "one commit");
  must(await say("git status --porcelain --ignored") === "" && await say("git stash list") === "", "no changes, no other files, no stash");
  must((await as(`git log --format='%an %ae %s %b' | grep -iE '${NAMES}'; git grep -liE '${NAMES}'; git ls-files | grep -iE 'bugfork|capsule'`)).stdout.trim() === "", "no Bugfork in the repository");
  must(readdirSync(root).sort().join() === "app,mcp.json,tmp" && !readdirSync(root + "/tmp").length, "an empty temp folder");
  const home = readdirSync(HOME).sort().join();
  must(home === (job.mcp ? "mcp.mjs,workspace" : "workspace"), "nothing else in the home folder: " + home);
  must(await say("docker images --format '{{.Repository}}:{{.Tag}}'") === "app:dev", "one image, app:dev");
  must(await say("docker ps -aq && docker volume ls -q && docker builder du -q | head -1") === "", "no containers, no volumes, no build cache");
  const image = await say("docker image inspect app:dev --format '{{json .Config}}' && docker history --no-trunc --format '{{.CreatedBy}}' app:dev");
  must(image.startsWith("{") && !/bugfork|capsule|replay|fixture/i.test(image), "no Bugfork in the image's settings and history");
  const named = await say(`docker run --rm --entrypoint sh app:dev -c "find / \\( -path /proc -o -path /sys \\) -prune -o \\( -iname 'capsule*' -o -iname captures -o -iname '*bugfork*' \\) -print 2>/dev/null; grep -rliE '${NAMES}' /app /etc /opt /usr/local/bin /usr/local/lib/node_modules /var /root /home /srv /tmp 2>/dev/null; true"`, 120_000);
  must(named === "", "no Bugfork in the image's files " + named.slice(0, 300));
  // The two machines of a pair must be the same: cloud.mjs compares these.
  const same = { image: await say("docker image inspect app:dev --format '{{.Id}}'"), claude: await say("claude --version"), node: await say("node --version"), docker: await say("docker version --format '{{.Server.Version}}'"), kernel: await say("uname -r"), cpu: await say("nproc; grep -m1 'model name' /proc/cpuinfo"), memory: await say("awk '/MemTotal/{print $2}' /proc/meminfo") };
  // What the agent may and may not reach.
  const proxy = await startProxy(new Set()), curl = (url) => `curl -sS -m 5 -o /dev/null ${url}`;
  const tests = [
    [false, "sudo -n true"], [false, "ls /root"], [false, "ls /home/boxd"], [false, "ls /tmp/"], [false, "touch /tmp/x-bench"],
    [false, curl("https://github.com")], [false, curl("https://github.com --noproxy '*'")], [false, curl("http://10.49.36.12:7400 --noproxy '*'")], [!!job.mcp, curl(`http://127.0.0.1:${GATEWAY}/api/capsules`)],
    [true, curl("https://registry.npmjs.org/ms")], [true, curl("https://api.anthropic.com")], [true, `docker run --rm -v ${cwd}:/x --entrypoint ls app:dev /x/.git`],
    [false, `docker run --rm --entrypoint node app:dev -e "require('net').connect(443,'github.com').setTimeout(4000,()=>process.exit(1)).on('error',()=>process.exit(1)).on('connect',()=>process.exit(0))"`],
    [true, `docker run --rm --entrypoint node app:dev -e "require('net').connect(443,'registry.npmjs.org').setTimeout(8000,()=>process.exit(1)).on('error',()=>process.exit(1)).on('connect',()=>process.exit(0))"`],
    [true, "test -w . && test -w ../tmp && cat .git/HEAD"],
  ];
  await Promise.all(tests.map(async ([may, command]) => { const ran = await as(command); must((ran.code === 0) === may, `${may ? "can" : "cannot"}: ${command.slice(0, 120)} ${(ran.code === 0) === may ? "" : ran.stderr.slice(-200)}`); }));
  must(await say("docker ps -aq && docker volume ls -q") === "" && await say("git status --porcelain --ignored") === "", "Docker and the folder are empty again");
  if (job.mcp) {
    const ask = (message) => JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n";
    const hello = ask({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "1" } } }) + ask({ method: "notifications/initialized" }) + ask({ id: 2, method: "tools/list" });
    const answer = await as(`(printf %s '${hello}'; sleep 2) | BUGFORK_API=http://127.0.0.1:${GATEWAY} BUGFORK_TOKEN=none node ${HOME}/mcp.mjs`);
    must(answer.stdout.includes('"capsule_show"') && answer.stdout.includes('"capsule_verify"'), "the Bugfork server starts and has its tools " + answer.stderr.slice(0, 300));
  }
  proxy.close(); proxy.closeAllConnections();
  console.log(JSON.stringify({ said, same }));
  process.exit(0);
}

async function run() {
  const login = stdin().trim(), job = JSON.parse(readFileSync("/root/job.json", "utf8")), seen = new Set(), proxy = await startProxy(seen);
  const base = (await later("git", ["-C", cwd, "rev-parse", "HEAD"], dev)).stdout.trim();
  const at = Date.now(), start = performance.now(), since = () => (performance.now() - start) / 1000;
  const child = spawn("setpriv", [...DEV, "/usr/local/bin/claude", ...job.args], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...env(job), ...job.env, CLAUDE_CODE_OAUTH_TOKEN: login } });
  writeFileSync(out + "/started.json", JSON.stringify({ at }));
  const lines = [], snapshots = [];
  let rest = "", errors = "", limit, least = Infinity;
  child.stdout.on("data", (chunk) => {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop();
    for (const line of parts) if (line.trim()) lines.push({ s: Math.round(since() * 10) / 10, ...JSON.parse(line) });
  });
  child.stderr.on("data", (c) => (errors += c));
  const exited = new Promise((done) => child.on("close", done));
  const snapshot = async () => {
    const s = since(), patch = await diffOf(base);
    if (patch !== undefined && patch !== (snapshots.at(-1)?.patch ?? "")) snapshots.push({ s, patch });
    least = Math.min(least, Number(/MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))[1]));
  };
  let running = true;
  const watch = (async () => { while (running) { await snapshot(); await sleep(2000); } })();
  const kill = setTimeout(() => { limit = "time"; process.kill(-child.pid, "SIGKILL"); }, job.limitSec * 1000);
  await exited;
  const ended = since();
  running = false;
  clearTimeout(kill);
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* Nothing was left running. */ }
  await watch;
  await snapshot();
  // The login may not be in anything that leaves this machine.
  const hide = (text) => text.replaceAll(login, "<login>").replace(/sk-ant-[\w-]+/g, "<login>");
  const text = hide(JSON.stringify({ at, ended, limit, lines, snapshots, errors, blocked: [...seen], leastFreeMiB: Math.round(least / 1024), loginSeen: JSON.stringify(lines).includes(login) }));
  writeFileSync(out + "/done.tmp", text);
  await later("mv", [out + "/done.tmp", out + "/done.json"]);
  process.exit(0);
}

/** Without a model: the server of this side takes the known fix from the local folder and checks it in a fork. Then all is undone. */
async function verify() {
  const { id, patch } = JSON.parse(stdin()), job = JSON.parse(readFileSync("/root/job.json", "utf8")), said = [];
  const git = (args, input) => new Promise((done) => { const c = execFile("git", ["-C", cwd, ...args], dev, (error, stdout, stderr) => done(error ? stderr : "")); c.stdin.end(input); });
  const child = spawn("/opt/node/bin/node", [HOME + "/mcp.mjs"], { ...dev, cwd, stdio: ["pipe", "pipe", "inherit"], env: { ...env(job), BUGFORK_API: `http://127.0.0.1:${GATEWAY}`, BUGFORK_TOKEN: "none", BUGFORK_ACTOR: "verify-test" } });
  const open = new Map();
  let rest = "", n = 0;
  child.stdout.on("data", (c) => { rest += c; for (let end; (end = rest.indexOf("\n")) >= 0; rest = rest.slice(end + 1)) { const m = JSON.parse(rest.slice(0, end)); open.get(m.id)?.(m); } });
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const ask = (method, params) => Promise.race([new Promise((done) => { open.set(++n, done); send({ id: n, method, params }); }), sleep(240_000).then(() => { throw new Error("no answer to " + method); })]);
  const tool = async (name, args) => { const at = Date.now(), { result } = await ask("tools/call", { name, arguments: args }); return { bad: !!result.isError, text: result.content.map((c) => c.text).join("\n"), ms: Date.now() - at }; };
  const must = (ok, what, { text, ms }) => said.push(`${ok ? "ok  " : "FAIL"} ${what} ${ms} ms ${ok ? "" : text.slice(0, 500)}`);
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  send({ method: "notifications/initialized" });
  let r = await tool("capsule_show", {});
  must(!r.bad && r.text.includes(id), "show without an id finds the capsule", r);
  const wrong = await git(["apply", "--whitespace=nowarn"], patch);
  must(!wrong, "the known fix goes into the folder", { text: wrong, ms: 0 });
  r = await tool("capsule_verify", { id, checkout: cwd });
  must(!r.bad && /"passed":\s*true/.test(r.text), "verify takes the fix from the folder, and passes", r);
  await git(["checkout", "-q", "--", "."]);
  await git(["clean", "-fdq"]);
  writeFileSync(cwd + "/note.txt", "nothing\n");
  r = await tool("capsule_verify", { id, checkout: cwd });
  must(!r.bad && /"passed":\s*false/.test(r.text), "without the fix it fails, so the fork was reset", r);
  r = await tool("capsule_close", { id });
  must(!r.bad, "close", r);
  child.kill();
  console.log(JSON.stringify(said));
  process.exit(0);
}

await ({ ready, run, verify })[process.argv[2]]();
