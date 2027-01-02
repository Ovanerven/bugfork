#!/usr/bin/env node
// The benchmark with each side in its own boxd machine, with its own CPU and memory. The two sides do not have to run at the
// same time: a saved side is used again, but only next to a side with exactly the same conditions. Rules: docs/CLOUD-RUNS.md.
// Results go to runs-boxd/<model>/ and never mix with runs of the Mac or of another model.
//   cloud.mjs snap <bug>...                        a snapshot with the bug's image and repository, without any login
//   cloud.mjs fresh <bug>...                       no model: both sides start, are fresh and the same, and Bugfork takes the known fix
//   cloud.mjs run <bug> <repeat> without|with      one side, then judged
//   cloud.mjs queue <repeat> without|with|both <bug>...  the same for many bugs, PAIRS (default 3) at once. both: the two sides of
//                                                  a bug start together, and a side that is already there is used again
// MODEL: default claude-opus-5-6. Needs bench-build (a boxd machine with the images clean-<bug>:dev) for snap, and for the rest what
// bench.mjs needs. CLAUDE_LOGIN_FILE names the file with Claude's login. It goes over stdin to the run machine, and nowhere else.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import * as b from "../bench.mjs";
import { translate } from "../clean/translate.mjs";

const own = fileURLToPath(new URL(".", import.meta.url)), { dir, here, later, sleep, sh, say } = b;
const MODEL = process.env.MODEL ?? b.MODEL, runs = `${here}runs-boxd/${MODEL}/`, raws = `${dir}/raw-boxd/${MODEL}`, SIZE = "4 vCPU, 16 GB", PAIRS = Number(process.env.PAIRS ?? 3), ARMS = ["without", "with"];
const WEEK = Number(process.env.WEEK ?? 0.93), FIVE = Number(process.env.FIVE ?? 0.85);
b.use({ runs, raw: raws });
// What a run machine may reach at all, containers included. boxd enforces it from outside the machine.
const EGRESS = ["api.anthropic.com", "*.anthropic.com", "claude.com", "*.claude.com", "claude.ai", "registry.npmjs.org", "registry-1.docker.io", "auth.docker.io", "production.cloudflare.docker.com", "production.cloudfront.docker.com", "docker-images-prod.6aa30f8b08e16409b46e0173d6de2f56.r2.cloudflarestorage.com", "deb.debian.org", "security.debian.org", "dl-cdn.alpinelinux.org", "cdn.alpinelinux.org"].join(",");
const fail = (why) => { throw new Error(why); };

// ---- machines. Only names that start with "bench-" and that this file made are ever removed. ----

async function boxd(...args) {
  for (let n = 0; ; n++) {
    const { code, stdout, stderr } = await later("boxd", [...args, "--json"], { timeout: 300_000 });
    if (!code) return stdout.trim() ? JSON.parse(stdout.slice(stdout.search(/[[{]/))) : undefined;
    if (n === 2) fail(`boxd ${args.slice(0, 3).join(" ")}: ${(stderr || stdout).slice(0, 300)}`);
    await sleep(3000);
  }
}
const SSH = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=10", "-o", "StrictHostKeyChecking=accept-new"];
/** A command in a machine. `input` goes over stdin, so a secret is in no command line and no log. */
function remote(machine, command, input = "", timeout = 300_000) {
  return new Promise((done) => {
    const child = spawn("ssh", [...SSH, machine + ".boxd", command], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const kill = setTimeout(() => child.kill("SIGKILL"), timeout);
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (code) => { clearTimeout(kill); done({ code, stdout, stderr }); });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
async function must(machine, command, input, timeout) {
  for (let n = 0; ; n++) {
    const made = await remote(machine, command, input, timeout);
    if (!made.code) return made.stdout.trim();
    // 255: ssh itself failed, so nothing ran.
    if (made.code !== 255 || n === 6) fail(`${machine}: ${(made.stderr || made.stdout).slice(-500)}`);
    await sleep(3000);
  }
}
const remove = (machine) => boxd("machine", "remove", machine, "-y").catch((error) => console.log("LOOK:", machine, "is still there:", error.message));
const tag = () => Math.random().toString(36).slice(2, 7);

async function snap(bug) {
  b.bugOf(bug);
  const machine = `bench-snap-${tag()}`, claude = sh("claude", ["--version"]).split(" ")[0];
  await boxd("machine", "new", machine, "--vcpu", "4", "--memory", "16G", "--isolated", "--networks=" + machine + "-net", "--auto-destroy-timeout=3600", "--auto-suspend-timeout=0");
  try {
    await must(machine, "true");
    // Two isolated machines cannot reach each other, so the image goes through this one.
    const quiet = SSH.join(" "), copied = await later("sh", ["-c", `ssh ${quiet} bench-build.boxd 'docker save clean-${bug}:dev | zstd -q -3 -T0' | ssh ${quiet} ${machine}.boxd 'zstd -dq | docker load -q'`], { timeout: 900_000 });
    if (copied.code) fail("the image did not arrive: " + copied.stderr.slice(-300));
    const head = (await must(machine, `cat > ~/base.sh && sudo bash ~/base.sh ${claude} ${bug} 2>~/base.err || { tail -5 ~/base.err; exit 1; }; rm -f ~/base.*`, readFileSync(own + "base.sh", "utf8"), 900_000)).split("\n").at(-1);
    const want = sh("git", ["-C", `${dir}/bugs/${bug}/clean`, "rev-parse", "HEAD"]);
    if (head !== want) fail(`${bug}: the repository ${head} is not the one of the Mac, ${want}`);
    if (await must(machine, "sudo find / -xdev -name '.credentials.json' -size +2c 2>/dev/null; sudo grep -rl sk-ant- /root /home/dev /etc 2>/dev/null; true")) fail("a login is in the snapshot");
    await boxd("snapshots", "save", machine, "bench-" + bug);
    say(bug, "saved as the snapshot", "bench-" + bug);
  } finally { await remove(machine); }
}

// ---- one side ----

let making = Promise.resolve();
/** One capsule at a time is made. Making one is heavy work for the host. */
const inTurn = (work) => { const mine = making.then(work, work); making = mine.catch(() => {}); return mine; };

/** Carries the requests of relay.mjs in the machine to the gateway here. Ends when the connection does. */
const relay = (made, machine, gateway) => new Promise((done) => {
  const child = made.tunnel = spawn("ssh", [...SSH, machine + ".boxd", "sudo /opt/node/bin/node /root/relay.mjs"], { stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.on("error", () => {});
  child.on("close", done);
  createInterface({ input: child.stdout }).on("line", (line) => {
    const { id, method, path, headers, body } = JSON.parse(line), back = (answer) => child.stdin.write(JSON.stringify({ id, ...answer }) + "\n");
    const ask = http.request({ host: "127.0.0.1", port: gateway, method, path, headers }, async (answer) => {
      const parts = [];
      try { for await (const part of answer) parts.push(part); } catch { return back({}); }
      const { "transfer-encoding": _, connection: __, ...kept } = answer.headers;
      back({ status: answer.statusCode, headers: kept, body: Buffer.concat(parts).toString("base64") });
    });
    ask.on("error", () => back({}));
    ask.end(Buffer.from(body, "base64"));
  });
});

/** A machine for one side, ready to start. The side with Bugfork also gets a way to its own gateway. */
async function side(bug, arm, job, gateway, times, lost) {
  const machine = `bench-${arm === "with" ? "b" : "a"}-${tag()}`, at = Date.now();
  await boxd("machine", "new", machine, "--from-snapshot", "bench-" + bug.bug, "--isolated", "--networks=" + machine + "-net", "--auto-destroy-timeout=5400", "--auto-suspend-timeout=0");
  await boxd("machine", "egress", machine, EGRESS);
  const made = { machine, arm, close: async () => { made.closed = true; made.tunnel?.kill(); await remove(machine); } };
  try {
    await must(machine, "true");
    times.boot = Date.now() - at;
    await must(machine, "sudo tee /root/side.mjs >/dev/null", readFileSync(own + "side.mjs", "utf8"));
    if (gateway) {
      await must(machine, "sudo tee /root/relay.mjs >/dev/null", readFileSync(own + "relay.mjs", "utf8"));
      (async () => { while (!made.closed) { await relay(made, machine, gateway); if (!made.closed) lost.push("the line to the machine broke"); await sleep(1000); } })();
    }
    if (gateway) await must(machine, "for n in $(seq 40); do ss -ltn | grep -q 127.0.0.1:7999 && exit 0; sleep 0.5; done; exit 1");
    made.fresh = JSON.parse((await must(machine, "sudo /opt/node/bin/node /root/side.mjs ready", JSON.stringify(job))).split("\n").at(-1));
    times.ready = Date.now() - at;
    return made;
  } catch (error) { await made.close(); throw error; }
}

/** Everything that has to be equal before two sides may be compared. */
async function conditions(bugName, same, args) {
  const snapshot = (await boxd("snapshots", "list")).find((x) => x.name === "bench-" + bugName) ?? fail("no snapshot of " + bugName);
  const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
  return { place: "boxd", size: SIZE, snapshot: `${snapshot.name}:${snapshot.version}`, ...same, model: MODEL, effort: b.EFFORT, prompt: hash(args[1]), rules: hash(args[args.indexOf("--append-system-prompt") + 1]), flags: hash(JSON.stringify(args.filter((_, i) => i !== 1))), limitSec: b.LIMIT_SEC, limitUsd: b.LIMIT_USD, egress: hash(EGRESS), harness: hash(readFileSync(own + "side.mjs", "utf8")) };
}

/** arms: one side for a run. Both only without a model. */
async function start(bugName, repeat, arms, { dry, judged } = {}) {
  const bug = b.bugOf(bugName), raw = `${raws}/${bugName}-${repeat}`, file = (arm) => `${runs}${b.name(bugName, repeat, arm)}`;
  if (!dry && arms.some((arm) => existsSync(file(arm) + ".json"))) fail(`${bugName} ${repeat} ${arms} exists`);
  const helped = arms.includes("with"), capsule = helped ? await inTurn(() => b.makeForRun(bug)) : undefined;
  for (const d of [raw, runs]) mkdirSync(d, { recursive: true });
  const verifies = [], lost = [], gateway = helped ? await b.startGateway(verifies, lost, bugName, capsule.id) : undefined, port = gateway?.address().port;
  const prompt = readFileSync(here + "prompt.txt", "utf8").trim().replace("{complaint}", () => bug.complaint).replace("{production}", () => bug.production).replace("{log}", () => readFileSync(b.logOf(bugName), "utf8").trimEnd());
  const rules = readFileSync(here + "rules.txt", "utf8").trim().replace("{ports}", "20000 to 20029");
  // The same for both sides: without its server, mcp__bugfork allows nothing.
  const args = ["-p", prompt, "--model", MODEL, "--effort", b.EFFORT, "--mcp-config", "/home/dev/workspace/job/mcp.json", "--strict-mcp-config", "--setting-sources", "", "--append-system-prompt", rules,
    "--disallowedTools", "WebSearch WebFetch Agent Task ListAgents SendMessage RemoteTrigger CronCreate", "--permission-mode", "acceptEdits", "--allowedTools", "Bash Read Edit Write Glob Grep mcp__bugfork",
    "--no-session-persistence", "--max-budget-usd", String(b.LIMIT_USD), "--output-format", "stream-json", "--verbose"];
  const job = { filed: bug.filed, args, limitSec: b.LIMIT_SEC, actor: "claude-code", head: sh("git", ["-C", `${dir}/bugs/${bugName}/clean`, "rev-parse", "HEAD"]) };
  const times = Object.fromEntries(arms.map((arm) => [arm, {}])), sides = [];
  let broken;
  try {
    const started = await Promise.allSettled(arms.map((arm) => side(bug, arm, { ...job, ...(arm === "with" && { mcp: readFileSync(dir + "/mcp.mjs", "utf8") }) }, arm === "with" ? port : 0, times[arm], lost)));
    for (const s of started) if (s.status === "fulfilled") sides.push(s.value);
    for (const s of started) if (s.status === "rejected") throw s.reason;
    for (const s of sides) {
      s.conditions = await conditions(bugName, s.fresh.same, args);
      writeFileSync(`${raw}/${s.arm}.fresh.txt`, s.fresh.said.join("\n") + "\n" + JSON.stringify(s.conditions) + "\n");
      const wrong = s.fresh.said.filter((l) => l.startsWith("FAIL"));
      if (wrong.length) fail(`not a fresh start for ${bugName}, ${s.arm}: ${wrong.join("; ")}`);
      say(bugName, s.arm, "is fresh,", s.fresh.said.length, "checks. Ready after", (times[s.arm].ready / 1000).toFixed(0), "s, boot", (times[s.arm].boot / 1000).toFixed(0), "s");
      // The other side may have run hours ago. It only counts next to this one when nothing differs.
      const other = ARMS.find((a) => a !== s.arm), old = sides.find((x) => x.arm === other)?.conditions ?? (existsSync(file(other) + ".json") && JSON.parse(readFileSync(file(other) + ".json", "utf8")).conditions);
      const differ = old ? Object.keys({ ...old, ...s.conditions }).filter((k) => old[k] !== s.conditions[k]) : [];
      if (differ.length) fail(`${bugName}: the two sides differ in ${differ.map((k) => `${k} (${old[k]} and ${s.conditions[k]})`).join(", ")}`);
    }
    let delay;
    if (helped) {
      const { machine } = sides.find((s) => s.arm === "with");
      // What the way to Bugfork costs, for one small request.
      delay = Math.round(1000 * await must(machine, "for n in 1 2 3 4 5; do curl -s -o /dev/null -w '%{time_total}\\n' http://127.0.0.1:7999/api/capsules; done | sort -n | sed -n 3p"));
      say(bugName, "one small request to Bugfork takes", delay, "ms");
      if (dry) {
        const folder = `${b.repo}apps/bugs/${bugName}/`, fix = bugName === "umami" ? b.repo + "infra/killtest/claude-code-fix.patch" : existsSync(folder + "fix.patch") ? folder + "fix.patch" : folder + "upstream.patch";
        const said = JSON.parse((await must(machine, "sudo /opt/node/bin/node /root/side.mjs verify", JSON.stringify({ id: capsule.id, patch: translate(bugName, readFileSync(fix, "utf8"), 2) }), 600_000)).split("\n").at(-1));
        for (const line of said) { console.log(bugName, line); if (line.startsWith("FAIL")) process.exitCode = 1; }
      }
    }
    if (dry) return;

    const login = readFileSync(process.env.CLAUDE_LOGIN_FILE ?? fail("CLAUDE_LOGIN_FILE is not set"), "utf8").trim();
    const done = await Promise.all(sides.map(async ({ machine, arm, conditions }) => {
      // The clock of the machine against this one, for the moment of each verify.
      const before = Date.now(), theirs = Number(await must(machine, "date +%s%3N")), skew = theirs - (before + Date.now()) / 2;
      await must(machine, "exec 3<&0; sudo setsid /opt/node/bin/node /root/side.mjs run <&3 >/dev/null 2>&1 & for n in $(seq 100); do sudo test -f /root/out/started.json && exit 0; sleep 0.1; done; exit 1", login + "\n");
      for (const until = Date.now() + (b.LIMIT_SEC + 180) * 1000; ; await sleep(5000)) {
        const look = await remote(machine, "sudo cat /root/out/done.json", "", 120_000);
        if (!look.code) return { arm, skew, conditions, ...JSON.parse(look.stdout) };
        if (Date.now() > until) return { arm, skew, conditions, at: before, ended: 0, lines: [], snapshots: [], errors: "the machine gave no result: " + look.stderr.slice(-200), blocked: [] };
      }
    }));
    const text = JSON.stringify(done);
    if (/sk-ant-/.test(text) || text.includes(login)) fail("the login is in a result. Nothing was saved.");
    if (done.some((d) => d.loginSeen)) say("LOOK:", bugName, "a command of the agent printed the login. It was removed before the result left the machine.");

    const rulesCommit = readFileSync(dir + "/rules-commit-boxd", "utf8").trim();
    for (const { arm, skew, conditions, at, ended, limit: hit, lines, snapshots, errors, blocked, leastFreeMiB } of done) {
      const all = lines.filter((l) => l.type === "result"), last = all.at(-1), limit = last?.subtype === "error_max_budget_usd" ? "price" : hit;
      writeFileSync(`${raw}/${arm}.jsonl`, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      writeFileSync(`${raw}/${arm}.snapshots.json`, JSON.stringify(snapshots));
      writeFileSync(`${raw}/${arm}.stderr`, errors);
      const server = lines.find((l) => l.subtype === "init")?.mcp_servers?.[0];
      const noTools = arm === "with" && server?.status !== "connected" && !lines.some((l) => l.type === "assistant" && JSON.stringify(l.message.content).includes('"mcp__bugfork__'));
      const unfinished = !limit && (!last || last.is_error);
      const voidReason = unfinished ? "Claude Code stopped: " + (last?.result ?? errors.slice(-200) ?? "no result").slice(0, 200) : noTools ? `the Bugfork server was not there for the agent: ${server?.status}` : arm === "with" && lost.length ? "the connection to the host failed: " + lost[0] : undefined;
      broken ??= voidReason;
      writeFileSync(file(arm) + ".json", b.clean(JSON.stringify({ bug: bugName, arm, at: new Date(at - skew).toISOString(), ...(limit && { limit }), void: !!voidReason, ...(voidReason && { voidReason }),
        seconds: Math.round(all.length && !limit ? last.s ?? ended : ended), ...b.usage(lines, last), started: at - skew, leastFreeMiB, ...(blocked.length && { blocked }), startMs: times[arm].ready, repeat, conditions, rulesCommit, cleaned: true,
        ...(arm === "with" && { bugfork: b.version(), bugforkDelayMs: delay, capsule }) }, null, 2)) + "\n");
    }
    if (helped) {
      writeFileSync(raw + "/shared.json", JSON.stringify({ verifies, blocked: [] }));
      for (const fork of (await b.capsuleOf(bug)).forks.filter((f) => f.by === job.actor)) {
        writeFileSync(`${raw}/${fork.machineId}.patch`, (await b.call("GET", `forks/${fork.machineId}/diff`).catch(() => ({ patch: "" }))).patch);
        await b.call("DELETE", `forks/${fork.machineId}`);
      }
    }
  } finally { await Promise.all(sides.map((s) => s.close())); gateway?.close(); gateway?.closeAllConnections(); }
  if (broken) { for (const arm of arms) { b.transcript(`${raw}/${arm}.jsonl`, file(arm) + ".jsonl"); console.log(b.name(bugName, repeat, arm).padEnd(28), "VOID " + broken); } return broken; }
  // The plain side needs a capsule only for the judge. JUDGE=later keeps the host free: `cloud.mjs judge` does it then.
  if (process.env.JUDGE !== "later" && judged !== false) await judge(bugName, repeat, arms, helped);
}
async function judge(bugName, repeat, arms, made) {
  const raw = `${raws}/${bugName}-${repeat}`;
  if (!existsSync(raw + "/shared.json")) writeFileSync(raw + "/shared.json", JSON.stringify({ verifies: [], blocked: [] }));
  await (made ? Promise.resolve() : inTurn(() => b.makeForRun(b.bugOf(bugName))));
  for (const arm of arms) await b.judgeRun(b.bugOf(bugName), repeat, arm);
}

/** The usage limits, before every run. Nothing starts when they are reached. */
async function mayStart() {
  for (;;) {
    if (existsSync(dir + "/stop")) return say("stopped: the file stop exists");
    const usage = await b.usageNow();
    if (!usage) { say("the limit is unknown, looking again in 2 minutes"); await sleep(120_000); continue; }
    say(`limit ${Math.round(usage.used * 100)}%, week ${Math.round(usage.week * 100)}%`);
    if (usage.week >= WEEK) return say(`stopped: ${WEEK * 100}% of the week is used`);
    if (usage.used < FIVE) return true;
    say("waiting for the reset at", new Date(usage.resetsAt).toTimeString().slice(0, 5));
    await sleep(Math.max(60_000, usage.resetsAt - Date.now() + 60_000));
  }
}
/** Trouble that passes by itself. Anything else is for a person to read. */
const PASSING = /limit|connect|network|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|socket|timed out|overloaded|API Error: 5/i;
async function queue(repeat, arms, names) {
  if (arms.includes("with")) await b.sameVersion();
  const file = (bug, arm) => `${runs}${b.name(bug, repeat, arm)}.json`, missing = (bug) => arms.filter((arm) => !existsSync(file(bug, arm))), waiting = names.filter((n) => missing(n).length);
  let stop = false;
  await Promise.all(Array.from({ length: PAIRS }, async (_, lane) => {
    await sleep(lane * 2000);
    while (!stop && waiting.length) {
      if (!await mayStart()) { stop = true; return; }
      const bug = waiting.shift();
      if (!bug) return;
      // Each side on its own: trouble with one does not throw away the other. The judge comes after both, because a new capsule
      // for the judge would take away the one that the side with Bugfork works in.
      const todo = missing(bug);
      await Promise.all(todo.map(async (arm) => {
        for (let n = 1; ; n++) {
          say("start", bug, arm);
          const why = await start(bug, repeat, [arm], { judged: false }).catch((error) => { say(`${bug} ${arm}: ${error.message.slice(0, 400)}`); return error.message; });
          if (!why) return;
          if (n === 3 || !PASSING.test(why)) return say("LOOK:", bug, arm, "is not done:", why.slice(0, 200));
          // A void run is done again. It is kept.
          if (existsSync(file(bug, arm)) && JSON.parse(readFileSync(file(bug, arm), "utf8")).void) for (const end of [".json", ".jsonl"]) { const f = b.name(bug, repeat, arm) + end, old = readdirSync(runs).filter((x) => x.startsWith("void-") && x.endsWith(f)).length + 1; if (existsSync(runs + f)) renameSync(runs + f, `${runs}void-${old}-${f}`); }
          if (!await mayStart()) { stop = true; return; }
        }
      }));
      const there = todo.filter((arm) => existsSync(file(bug, arm)) && !JSON.parse(readFileSync(file(bug, arm), "utf8")).void);
      if (there.length && process.env.JUDGE !== "later") await judge(bug, repeat, there, there.includes("with")).catch((error) => say("LOOK:", bug, "has no judge yet:", error.message.slice(0, 300)));
    }
  }));
  say("the queue is done", waiting.length ? "without " + waiting.join(" ") : "");
}

const [command, ...args] = process.argv.slice(2);
if (command === "snap") for (const bug of args) await snap(bug).catch((error) => { console.log("FAIL", bug, error.message); process.exitCode = 1; });
else if (command === "fresh") await Promise.all(Array.from({ length: PAIRS }, async () => { for (let bug; (bug = args.shift());) await start(bug, "fresh", process.env.NO_HOST ? ["without"] : ARMS, { dry: true }).then(() => console.log("ready", bug), (error) => { console.log("FAIL", bug, error.message); process.exitCode = 1; }); }));
else if (command === "run") await start(args[0], Number(args[1]), [ARMS.includes(args[2]) ? args[2] : fail("say without or with")]);
else if (command === "judge") await judge(args[0], Number(args[1]), args[2] ? [args[2]] : ARMS);
else if (command === "queue") await queue(Number(args[0]), args[1] === "both" ? ARMS : ARMS.includes(args[1]) ? [args[1]] : fail("say without, with or both"), args.slice(2));
else { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 11).join("\n")); process.exitCode = 1; }
process.exit();
