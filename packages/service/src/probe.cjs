// Runs inside a copy of the machine, never in production. It switches on the debugger that every Node process has, sends
// one request to the app and writes down what happened. Node 18 and later, no dependencies, only local addresses.
//
// Input, a JSON file:
//   request  { method, url, headers, body }
//   port     the port that requests go to, to find the app's process
//   root     the folder of the app's code
//   at       places to stop at: [{ url, line, column }], as the debugger counts (from 0)
//   throws   also stop at every error that is thrown
//   hold     { visit }: wait at the first place, on that visit, until <out>.go exists. It says what to change there:
//            { set: [{ name, path, code }], again }. The code "missing" takes the key away.
//            again: how often to send the request once more, without the debugger, when the change made it work
// Output: <out>.held when it waits, <out> when the request has an answer, <out>.again after the ones that follow.
"use strict";
const fs = require("fs"), http = require("http"), net = require("net");
const input = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const MAX_EVENTS = 300, MAX_VISITS = 40, MAX_MS = 40_000, MAX_AGAIN_MS = 20_000;
/** JSON has no undefined, and a key that holds it is not a missing key. */
const UNDEFINED = '"\\u0000undefined"';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const save = (path, value) => { fs.writeFileSync(path + ".tmp", JSON.stringify(value)); fs.renameSync(path + ".tmp", path); };

/**
 * The app's process. A replay image may have a supervisor that answers on the port and passes requests on to the app:
 * then it is the Node process below it that listens on a port of its own.
 */
function appPid() {
  const listening = new Map();
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let rows = [];
    try { rows = fs.readFileSync(table, "utf8").split("\n").slice(1); } catch { /* No IPv6. */ }
    for (const row of rows) {
      const c = row.trim().split(/\s+/);
      if (c[3] === "0A") listening.set(`socket:[${c[9]}]`, parseInt(c[1].split(":")[1], 16));
    }
  }
  const all = new Map();
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const ports = fs.readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
        try { return listening.get(fs.readlinkSync(`/proc/${pid}/fd/${fd}`)) ?? []; } catch { return []; }
      });
      const parent = +fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[1];
      all.set(+pid, { ports, parent, node: /\/node$/.test(fs.readlinkSync(`/proc/${pid}/exe`)) });
    } catch { /* Gone, or not ours to read. */ }
  }
  const front = [...all].find(([, p]) => p.ports.includes(input.port))?.[0];
  if (!front) throw new Error(`nothing listens on port ${input.port}`);
  const below = (pid) => { for (let p = all.get(pid)?.parent; p; p = all.get(p)?.parent) if (p === front) return true; return false; };
  const app = [...all].find(([pid, p]) => p.node && p.ports.length && below(pid))?.[0] ?? front;
  if (!all.get(app).node) throw new Error("the app is not a Node process");
  return app;
}

const target = () => new Promise((ok, no) => {
  http.get({ host: "127.0.0.1", port: 9229, path: "/json" }, (res) => {
    let body = "";
    res.on("data", (c) => (body += c)).on("end", () => { try { ok(new URL(JSON.parse(body)[0].webSocketDebuggerUrl).pathname); } catch (e) { no(e); } });
  }).on("error", no);
});

/** The part of a websocket client that the debugger needs: Node 18 and 20 have none. */
function socket(path, onMessage) {
  return new Promise((ok, no) => {
    const s = net.connect(9229, "127.0.0.1", () => s.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:9229\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: YnVnZm9ya2J1Z2Zvcms=\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    let chunks = [], size = 0, open = false, parts = [];
    const join = () => { const all = Buffer.concat(chunks); chunks = [all]; return all; };
    const send = (message) => {
      const body = Buffer.from(JSON.stringify(message));
      const head = Buffer.alloc(14);
      head[0] = 0x81;
      let at = 2;
      if (body.length < 126) head[1] = 0x80 | body.length;
      else if (body.length < 65536) { head[1] = 0xfe; head.writeUInt16BE(body.length, 2); at = 4; }
      else { head[1] = 0xff; head.writeBigUInt64BE(BigInt(body.length), 2); at = 10; }
      s.write(Buffer.concat([head.subarray(0, at + 4), body])); // A mask of zeros.
    };
    s.on("error", no);
    s.on("data", (data) => {
      chunks.push(data);
      size += data.length;
      for (;;) {
        if (!open) {
          const all = join(), end = all.indexOf("\r\n\r\n");
          if (end < 0) return;
          chunks = [all.subarray(end + 4)];
          size = chunks[0].length;
          open = true;
          ok({ send, close: () => new Promise((done) => s.once("close", done).destroy()) });
        }
        if (size < 2) return;
        if (chunks[0].length < 10) join();
        const head = chunks[0];
        let length = head[1] & 127, from = 2;
        if (length === 126) { if (size < 4) return; length = head.readUInt16BE(2); from = 4; }
        else if (length === 127) { if (size < 10) return; length = Number(head.readBigUInt64BE(2)); from = 10; }
        if (size < from + length) return;
        const all = join();
        if ((all[0] & 15) < 3) {
          parts.push(all.subarray(from, from + length));
          if (all[0] & 128) { const text = Buffer.concat(parts).toString(); parts = []; onMessage(JSON.parse(text)); }
        }
        chunks = [all.subarray(from + length)];
        size = chunks[0].length;
      }
    });
  });
}

/** In the app: a value as code, when it is plain data that can be made again somewhere else. */
const AS_CODE = `function () {
  const seen = new Set();
  const plain = (v, deep) => {
    if (v === null || ["string", "boolean", "undefined"].includes(typeof v)) return true;
    if (typeof v === "number") return Number.isFinite(v);
    if (typeof v !== "object" || deep > 6 || seen.has(v) || seen.size > 2000) return false;
    seen.add(v);
    const p = Object.getPrototypeOf(v);
    if (Array.isArray(v) ? false : p !== null && Object.getPrototypeOf(p) !== null) return false;
    return Reflect.ownKeys(v).every((k) => {
      const d = Object.getOwnPropertyDescriptor(v, k);
      return (Array.isArray(v) && k === "length") || (typeof k === "string" && "value" in d && plain(d.value, deep + 1));
    });
  };
  if (!plain(this, 0)) return;
  const code = JSON.stringify(this, (key, v) => (v === undefined ? "\\0undefined" : v));
  return code.length < 20000 ? code : undefined;
}`;

async function main() {
  const root = fs.realpathSync(input.root) + "/";
  process.kill(appPid(), "SIGUSR1");
  let path;
  for (const until = Date.now() + 10_000; !path; await sleep(20)) {
    path = await target().catch(() => undefined);
    if (!path && Date.now() > until) throw new Error("the app's debugger did not open");
    if (path) break;
  }
  let id = 0, wake = () => {};
  const waiting = new Map(), scripts = new Map(), paused = [];
  const { send, close } = await socket(path, (m) => {
    if (m.id) { waiting.get(m.id)(m); waiting.delete(m.id); }
    else if (m.method === "Debugger.scriptParsed") scripts.set(m.params.scriptId, m.params);
    else if (m.method === "Debugger.paused") { paused.push(m.params); wake(); }
  });
  const call = (method, params = {}) => new Promise((ok, no) => {
    waiting.set(++id, (m) => (m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result)));
    send({ id, method, params });
  });
  await call("Runtime.enable");
  await call("Debugger.enable");

  const file = (url) => { try { return url.startsWith("file://") ? decodeURIComponent(new URL(url).pathname) : url; } catch { return url; } };
  const ours = (path) => path.startsWith(root) && !/(^|\/)bugfork\.[cm]?[jt]s$/.test(path);
  const maps = new Map(), texts = new Map();
  function place(script, line, column) {
    if (!maps.has(script.scriptId)) {
      const inline = /^data:application\/json[^,]*;base64,(.*)$/.exec(script.sourceMapURL || "");
      let map;
      try { if (inline) map = new (require("module").SourceMap)(JSON.parse(Buffer.from(inline[1], "base64").toString())); } catch { /* Shown as it runs. */ }
      maps.set(script.scriptId, map);
    }
    const entry = maps.get(script.scriptId)?.findEntry(line, column);
    return entry?.originalLine !== undefined ? entry.originalLine + 1 : line + 1;
  }
  function codeAt(path, line) {
    if (!texts.has(path)) { let t = []; try { t = fs.readFileSync(path, "utf8").split("\n"); } catch { /* Not a file. */ } texts.set(path, t); }
    return (texts.get(path)[line - 1] ?? "").trim().slice(0, 200);
  }

  function text(v) {
    if (v.type === "undefined") return "undefined";
    if (v.type === "string") return JSON.stringify(v.value).slice(0, 300);
    if (v.unserializableValue) return v.unserializableValue;
    if (v.value !== undefined) return String(v.value);
    if (!v.preview) return (v.description ?? v.type).slice(0, 200);
    const list = v.subtype === "array";
    const items = v.preview.properties.slice(0, 12).map((p) => (list ? "" : p.name + ": ") + (p.type === "string" ? JSON.stringify(p.value) : p.value || p.type));
    return `${list ? "" : v.preview.description === "Object" ? "" : v.preview.description + " "}${list ? "[" : "{"}${items.join(", ")}${v.preview.overflow ? ", …" : ""}${list ? "]" : "}"}`.slice(0, 400);
  }
  async function code(v) {
    if (v.type === "undefined") return "undefined";
    if (v.type === "string") return v.value.length < 20000 ? JSON.stringify(v.value) : undefined;
    if (v.unserializableValue) return v.unserializableValue;
    if (v.value !== undefined) return JSON.stringify(v.value); // Numbers, booleans and null.
    if (v.type !== "object" || !v.objectId) return undefined;
    return (await call("Runtime.callFunctionOn", { objectId: v.objectId, functionDeclaration: AS_CODE, returnByValue: true }).catch(() => undefined))?.result?.value;
  }
  async function variables(frame, each) {
    const names = new Set();
    for (const [scopeNumber, scope] of frame.scopeChain.entries()) {
      if (!["local", "block", "catch", "closure"].includes(scope.type)) continue;
      const { result } = await call("Runtime.getProperties", { objectId: scope.object.objectId, ownProperties: true, generatePreview: true });
      // The scope of a CommonJS module or a bundle can hold hundreds.
      if (scope.type === "closure" && result.length > 40) continue;
      for (const { name, value } of result.slice(0, 60)) {
        if (names.has(name) || !value || value.type === "function" || (scope.type === "local" && ["exports", "module", "require"].includes(name))) continue;
        names.add(name);
        await each(name, value, scopeNumber);
      }
    }
  }
  async function describe(frame, deep) {
    const script = scripts.get(frame.location.scriptId) ?? { url: "" };
    const { lineNumber: line, columnNumber: column = 0 } = frame.location;
    const path = file(script.url), at = place(script, line, column);
    const out = { file: path, line: at, function: frame.functionName || "(anonymous)", raw: { url: script.url, line, column } };
    if (!ours(path)) return { ...out, outside: true };
    out.code = codeAt(path, at);
    if (deep) {
      out.variables = {};
      await variables(frame, async (name, value) => void (out.variables[name] = { text: text(value), code: await code(value) }));
    }
    return out;
  }
  const isOurs = (frame) => ours(file(scripts.get(frame.location.scriptId)?.url ?? ""));
  const stack = async (frames, deep) => {
    const out = [];
    for (const frame of frames.filter(isOurs).slice(0, 8)) out.push(await describe(frame, deep && out.length < 6));
    return out;
  };

  /** Puts one value in place of another and says whether it is there now. */
  async function change(frame, { name, path = [], code: value }) {
    const at = (path) => name + path.map((key) => `[${JSON.stringify(key)}]`).join("");
    const expression = at(path);
    const run = (expression) => call("Debugger.evaluateOnCallFrame", { callFrameId: frame.callFrameId, expression });
    if (value === "missing") {
      // Only an ordinary key that can go, and only when it is gone.
      const gone = await run(`((t, key) => {
        const d = Object.getOwnPropertyDescriptor(t, key);
        return !!d && "value" in d && d.configurable && delete t[key] && !Object.prototype.hasOwnProperty.call(t, key);
      })(${at(path.slice(0, -1))}, ${JSON.stringify(path.at(-1))})`);
      return gone.result.value === true;
    }
    if (!path.length && !/^[[{]/.test(value)) {
      // Also works for a const.
      let scopeNumber;
      await variables(frame, async (n, _value, number) => { if (n === name) scopeNumber = number; });
      const newValue = value === "undefined" ? {} : /^-?(NaN|Infinity|0$|\d+n$)/.test(value) && value !== "0" ? { unserializableValue: value } : { value: JSON.parse(value) };
      if (scopeNumber !== undefined) await call("Debugger.setVariableValue", { scopeNumber, variableName: name, newValue, callFrameId: frame.callFrameId }).catch(() => {});
    } else {
      // An object is filled with the new content where it can be: that also works for a const.
      await run(`((t, v) => {
        if (typeof t !== "object" || !t || typeof v !== "object" || !v || Array.isArray(t) !== Array.isArray(v)) return ${expression} = v;
        for (const key of Object.keys(t)) delete t[key];
        if (Array.isArray(t)) t.length = v.length;
        Object.assign(t, v);
      })(${expression}, (${value.replaceAll(UNDEFINED, "undefined")}))`);
    }
    return (await code((await run(expression)).result)) === value;
  }

  const places = [];
  for (const at of input.at ?? []) {
    places.push((await call("Debugger.setBreakpointByUrl", { url: at.url, lineNumber: at.line, columnNumber: at.column })).breakpointId);
  }
  if (input.throws) await call("Debugger.setPauseOnExceptions", { state: "all" });

  const events = [], visits = places.map(() => 0);
  let answer, asked, before;
  const started = Date.now();
  const r = input.request, url = new URL(r.url);
  // Every request on a connection of its own, as from another visitor.
  const ask = (timeout) => new Promise((done) => {
    const req = http.request({ host: url.hostname, port: url.port, path: url.pathname + url.search, method: r.method, headers: r.headers, agent: new http.Agent(http.globalAgent.options) }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c)).on("end", () => {
        done({ status: res.statusCode, fingerprint: res.headers["x-capsule-fingerprint"], body: body.slice(0, 500), hash: require("crypto").createHash("sha256").update(body).digest("hex") });
      });
    });
    req.on("error", (error) => done({ status: 0, body: error.message }));
    if (timeout) setTimeout(() => req.destroy(new Error("no answer in time")), timeout).unref();
    req.end(r.body);
  });
  ask().then((got) => { answer = got; wake(); });

  while (!answer || paused.length) {
    if (!paused.length) {
      if (Date.now() - started > MAX_MS && !input.hold) break;
      await new Promise((ok) => { wake = ok; setTimeout(ok, 1000); });
      continue;
    }
    const p = paused.shift();
    const hit = places.indexOf(p.hitBreakpoints?.[0]);
    if (hit >= 0) visits[hit]++;
    if (input.hold) {
      if (hit === 0 && visits[0] >= input.hold.visit) {
        const now = await describe(p.callFrames[0], true);
        if (!asked) {
          before = now.variables;
          save(input.out + ".held", { frame: now });
          while (!fs.existsSync(input.out + ".go")) await sleep(10);
          asked = JSON.parse(fs.readFileSync(input.out + ".go", "utf8"));
          asked.changed = 0;
        }
        // Later visits that bring the same value get the same change: a function is often called twice for one answer.
        for (const set of asked.set ?? []) {
          if (now.variables[set.name]?.text === before[set.name]?.text && (await change(p.callFrames[0], set))) asked.changed++;
        }
      }
    } else if (events.length < MAX_EVENTS && p.callFrames.some(isOurs) && (hit < 0 || visits[hit] <= MAX_VISITS)) {
      const thrown = p.reason === "exception" || p.reason === "promiseRejection";
      events.push({
        ...(hit >= 0 ? { place: hit, visit: visits[hit] } : {}),
        ...(thrown ? { error: { name: (p.data?.className ?? "Error"), message: String(p.data?.description ?? p.data?.value ?? "").split("\n    at ")[0].slice(0, 500) } } : {}),
        // At a place only its own frame matters.
        frames: hit >= 0 && !thrown ? [await describe(p.callFrames[0], true)] : await stack(p.callFrames, false),
      });
    }
    await call("Debugger.resume").catch(() => {});
  }
  save(input.out, { node: process.version, ms: Date.now() - started, answer, events, visits, ...(asked ? { changed: asked.changed } : {}) });

  // The first answer is written: whatever happens from here, it counts.
  if (!asked?.again || !(answer?.status >= 200 && answer.status < 400)) return;
  try {
    // The app runs on its own again. Closing the connection also takes away every breakpoint that is left.
    await call("Debugger.disable");
    await close();
    const from = Date.now(), answers = [];
    for (let n = 0; n < asked.again; n++) {
      const { status, fingerprint } = await ask(MAX_AGAIN_MS);
      answers.push({ status, fingerprint });
    }
    save(input.out + ".again", { ms: Date.now() - from, answers });
  } catch (error) { save(input.out + ".again", { failed: String(error.stack) }); }
}

main().then(() => process.exit(0), (error) => { save(input.out, { failed: String(error.stack) }); process.exit(1); });
