import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { again, diagnose, differences, shown, type Tools } from "../src/diagnose.ts";
import { againText } from "../src/render.ts";
import type { Vm } from "../src/vm.ts";
import { fixture } from "./harness.ts";

const value = (v: unknown) => ({ text: JSON.stringify(v) ?? "undefined", code: JSON.stringify(v) ?? "undefined" });
const labels = (found: ReturnType<typeof differences>) => found.map((d) => [d.name, ...d.path].join("."));

describe("differences between two copies", () => {
  it("finds the one field that differs and leaves out what is equal", () => {
    const found = differences({ period: value({ zone: "Etc/Unknown", year: 2027 }), n: value(1) }, { period: value({ zone: "UTC", year: 2027 }), n: value(1) });
    expect(found).toEqual([{ name: "period", path: ["zone"], code: '"UTC"', from: '"Etc/Unknown"', to: '"UTC"' }]);
  });
  it("offers the whole object first when several of its fields differ", () => {
    expect(labels(differences({ v: value({}) }, { v: value({ day: 3, month: 4 }) }))).toEqual(["v", "v.day", "v.month"]);
  });
  it("tries clock readings last, and never Bugfork's own headers", () => {
    const found = differences(
      { now: value(1798816613627), headers: value({ "x-capsule-request-id": "a", host: "a" }), url: value("") },
      { now: value(1798816620139), headers: value({ "x-capsule-request-id": "b", host: "b" }), url: value(undefined) });
    expect(labels(found)).toEqual(["headers.host", "url", "now"]);
  });
  it("tells a missing key from one that is undefined, and tries a pair of those last", () => {
    const gone = { text: "{a: undefined}", code: '{"a":"\\u0000undefined","b":1}' };
    expect(differences({ v: value({ b: 1, a: 9 }) }, { v: value({ b: 1 }) })).toEqual([{ name: "v", path: ["a"], code: "missing", from: "9", to: "missing" }]);
    expect(differences({ v: value({ b: 1, a: 9 }) }, { v: gone })).toEqual([{ name: "v", path: ["a"], code: "undefined", from: "9", to: "undefined" }]);
    expect(labels(differences({ v: gone, n: value(1) }, { v: value({ b: 1 }), n: value(2) }))).toEqual(["n", "v.a"]);
    expect(shown("v", gone.code)).toBe('{"a":undefined,"b":1}');
    expect(shown("v.token", "missing")).toBe("missing");
  });
  it("leaves out what cannot be made again in another copy", () => {
    expect(differences({ socket: { text: "Socket {}" } }, { socket: { text: "Socket {…}" } })).toEqual([]);
  });
});

describe("values that are shown", () => {
  it("hides secrets by name and by form, at any depth", () => {
    expect(shown("config.apiKey", '"abc"')).toBe("[hidden]");
    expect(shown("config", '{"db":{"password":"abc","port":5432},"auth":{"user":"u"}}')).toBe('{"db":{"password":"[hidden]","port":5432},"auth":"[hidden]"}');
    expect(shown("config", 'Config {port: 80, apiKey: "a, b", next: 1}')).toBe("Config {port: 80, apiKey: [hidden], next: 1}");
    expect(shown("url", '"postgres://me:abc@db:5432/app"')).toBe('"postgres://[hidden]@db:5432/app"');
    expect(shown("h", '"Bearer abc.def"')).toBe('"[hidden]"');
  });
  it("leaves ordinary values alone", () => {
    for (const [name, text] of [["period.timeZone", '"Etc/Unknown"'], ["ARRAY_BUFFER_SIZE", "6442450928"], ["author", '"Sam"'], ["token", "undefined"], ["the machine's memory", "1969 MiB"]] as const)
      expect(shown(name, text)).toBe(text);
  });
});

describe("the requests after one that worked", () => {
  it("counts only the original error as coming back", () => {
    expect(again([{ status: 500, fingerprint: "a" }, { status: 200 }], "a", 1)).toEqual({ statuses: [500, 200], errorOn: 2, ms: 1 });
    expect(again([{ status: 200 }, { status: 500, fingerprint: "a" }], "a", 1)).toMatchObject({ errorOn: 3 });
    expect(again([{ status: 409 }, { status: 500, fingerprint: "b" }], "a", 1)).toEqual({ statuses: [409, 500], ms: 1 });
  });
  it("says only that it stays fixed when both worked", () => {
    expect(againText({ statuses: [500, 200], errorOn: 2, ms: 1 })).toBe("comes back on request 2");
    expect(againText({ statuses: [200, 302], ms: 1 })).toBe("stays fixed");
    expect(againText({ statuses: [409, 0], ms: 1 })).toBe("then no answer on request 3");
  });
});

describe("a host that is too busy", () => {
  const bundle = fixture();
  const frame = { file: "/app/a.js", line: 3, function: "f", code: "new ArrayBuffer(SIZE)", raw: { url: "file:///app/a.js", line: 2, column: 0 }, variables: { SIZE: { text: "6", code: "6" } } };
  const error = { name: bundle.error.name, message: `${bundle.error.name}: no` };
  /** Copies in which every request fails, until one is given more memory. */
  function host(grow: (memoryMiB: number) => Promise<void>, later?: { status: number; fingerprint?: string }[], enough = 0) {
    const asked = new Map<string, Record<string, any>>(), grown = new Set<string>();
    let n = 0;
    const vm = {
      writeFile: async (id: string, path: string, content: string) => { if (path.endsWith("probe.json")) asked.set(id, JSON.parse(content)); },
      grow: async (id: string, memoryMiB: number) => { await grow(memoryMiB); if (memoryMiB >= enough) grown.add(id); },
      exec: async (id: string, argv: string[]) => {
        const ask = asked.get(id);
        const answer = grown.has(id) ? { status: 200, body: "" } : { status: 500, body: "", fingerprint: bundle.error.fingerprint };
        const stopped = { place: 0, visit: 1, frames: [frame] };
        if (argv[2]?.includes("cat /tmp/bugfork-probe.again")) return later ? { code: 0, stdout: JSON.stringify({ ms: 2, answers: later }), stderr: "" } : { code: 1, stdout: "", stderr: "" };
        const value = argv[2]?.includes(".held") ? { frame } : { node: "v24", ms: 1, answer, visits: [1], events: ask?.at ? [stopped, { error, frames: [frame] }] : [{ error, frames: [frame] }] };
        return { code: 0, stdout: JSON.stringify(value), stderr: "" };
      },
    } as unknown as Vm;
    const tools: Tools = { vm, appPort: 1, root: "/app", memory: { from: 2048, to: 8192 }, fork: async () => `m${++n}`, remove: async () => {}, save: async () => "paused" };
    return diagnose(tools, bundle, { pointId: "p", trail: [] }, undefined);
  }
  it("keeps the line when the memory cannot be tried", async () => {
    const found = await host(() => Promise.reject(new Error("timed out")));
    expect(found).toMatchObject({ where: { file: "/app/a.js", line: 3 }, paused: { line: 3 }, tries: [], incomplete: "the machine's memory was not tried: timed out" });
    expect(found!.cause).toBeUndefined();
  });
  it("tries once more, and then finds the cause", async () => {
    let first = true;
    const found = await host(async () => { if (first) { first = false; throw new Error("timed out"); } });
    expect(found).toMatchObject({ cause: { variable: "the machine's memory", working: "8192 MiB" } });
    expect(found!.incomplete).toBeUndefined();
    // Nobody could be asked again, and nothing is said about it.
    expect(found!.cause).not.toHaveProperty("again");
  });
  it("finds how much memory is enough", async () => {
    const found = await host(async () => {}, undefined, 7168);
    expect(found!.sizes!.map((s) => [s.memoryMiB / 1024, s.works])).toEqual([[2, false], [3, false], [4, false], [5, false], [6, false], [7, true], [8, true]]);
  });
  it("says when the error comes back", async () => {
    const found = await host(async () => {}, [{ status: 200 }, { status: 500, fingerprint: bundle.error.fingerprint }]);
    expect(found).toMatchObject({ cause: { again: { statuses: [200, 500], errorOn: 3 } }, tries: [{ fixed: true, again: { errorOn: 3 } }] });
  });
});

// The probe reads /proc to find the app, so this part runs on Linux only.
describe.runIf(process.platform === "linux")("the probe in a real Node process", () => {
  it("stops at the error, reads the variables, changes one and lets the request finish", async () => {
    const dir = mkdtempSync(join(tmpdir(), "probe-"));
    let app: ChildProcess | undefined;
    try {
      writeFileSync(join(dir, "app.js"), [
        'const http = require("http");',
        "function total(order) {",
        '  if (order.rate === undefined) throw new Error("no rate");',
        "  return order.price * order.rate;",
        "}",
        "http.createServer((req, res) => {",
        "  try { const order = { price: 4 }; res.end(String(total(order))); } catch (e) { res.statusCode = 500; res.end(e.message); }",
        '}).listen(18080, "127.0.0.1", () => console.log("ready"));',
      ].join("\n"));
      cpSync(new URL("../src/probe.cjs", import.meta.url), join(dir, "probe.cjs"));
      app = spawn(process.execPath, ["app.js"], { cwd: dir });
      await new Promise((ready) => app!.stdout!.once("data", ready));
      const ask = (extra: object) => {
        const out = join(dir, "out");
        rmSync(out, { force: true });
        writeFileSync(join(dir, "in.json"), JSON.stringify({ request: { method: "GET", url: "http://127.0.0.1:18080/", headers: {} }, port: 18080, root: dir, out, ...extra }));
        execFileSync(process.execPath, [join(dir, "probe.cjs"), join(dir, "in.json")]);
        return JSON.parse(readFileSync(out, "utf8"));
      };
      const thrown = ask({ throws: true });
      expect(thrown.answer.status).toBe(500);
      expect(thrown.events[0]).toMatchObject({ error: { message: "Error: no rate" }, frames: [{ function: "total", line: 3 }, { line: 7 }] });
      const at = [thrown.events[0].frames[1].raw];
      expect(ask({ at }).events[0].frames[0].variables.order).toMatchObject({ code: '{"price":4}' });
      writeFileSync(join(dir, "out.go"), JSON.stringify({ set: [{ name: "order", path: ["rate"], code: "2" }] }));
      expect(ask({ at, hold: { visit: 1 } })).toMatchObject({ changed: 1, answer: { status: 200, body: "8" } });
      expect(existsSync(join(dir, "out.held"))).toBe(true);
      expect(existsSync(join(dir, "out.again"))).toBe(false);
    } finally {
      app?.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("takes a key away, and then asks again without the debugger", async () => {
    const dir = mkdtempSync(join(tmpdir(), "probe-"));
    let app: ChildProcess | undefined;
    try {
      // As in honojs/node-server issue 400: the server writes into an object that the app uses again.
      writeFileSync(join(dir, "app.js"), [
        'const http = require("http"), HEADERS = { type: "a", note: undefined }, FIXED = Object.defineProperty({}, "size", { value: 1, enumerable: true });',
        "function answer(headers, fixed) {",
        '  if ("size" in headers) throw new Error("size is there");',
        "  return headers.type;",
        "}",
        "http.createServer((req, res) => {",
        '  try { const text = answer(HEADERS, FIXED); HEADERS.size = text.length; res.end(text); } catch (e) { res.statusCode = 500; res.setHeader("x-capsule-fingerprint", "f"); res.end(e.message); }',
        '}).listen(18081, "127.0.0.1", () => console.log("ready"));',
      ].join("\n"));
      cpSync(new URL("../src/probe.cjs", import.meta.url), join(dir, "probe.cjs"));
      const out = join(dir, "out");
      const ask = async (set: object) => {
        app?.kill();
        app = spawn(process.execPath, ["app.js"], { cwd: dir });
        await new Promise((ready) => app!.stdout!.once("data", ready));
        await fetch("http://127.0.0.1:18081/").then((r) => r.text());
        const run = (extra: object) => {
          for (const file of [out, `${out}.again`, `${out}.held`]) rmSync(file, { force: true });
          writeFileSync(join(dir, "in.json"), JSON.stringify({ request: { method: "GET", url: "http://127.0.0.1:18081/", headers: {} }, port: 18081, root: dir, out, ...extra }));
          execFileSync(process.execPath, [join(dir, "probe.cjs"), join(dir, "in.json")]);
          return JSON.parse(readFileSync(out, "utf8"));
        };
        const at = [run({ throws: true }).events[0].frames[1].raw];
        // The line of answer() itself, so that both objects are its variables.
        writeFileSync(`${out}.go`, JSON.stringify({ set: [set], again: 2 }));
        const got = run({ at: [{ ...at[0], line: 2, column: 2 }], hold: { visit: 1 } });
        return { ...got, held: JSON.parse(readFileSync(`${out}.held`, "utf8")).frame.variables };
      };
      const gone = await ask({ name: "headers", path: ["size"], code: "missing" });
      expect(gone.held.headers.code).toBe('{"type":"a","note":"\\u0000undefined","size":1}');
      expect(gone).toMatchObject({ changed: 1, visits: [1], answer: { status: 200, body: "a" } });
      // The request that worked wrote the key again.
      expect(JSON.parse(readFileSync(`${out}.again`, "utf8")).answers).toEqual([{ status: 500, fingerprint: "f" }, { status: 500, fingerprint: "f" }]);
      expect(await ask({ name: "headers", path: ["size"], code: "undefined" })).toMatchObject({ changed: 1, answer: { status: 500 } });
      expect(existsSync(`${out}.again`)).toBe(false);
      expect(await ask({ name: "headers", path: [], code: '{"type":"b","note":"\\u0000undefined"}' })).toMatchObject({ changed: 1, answer: { body: "b" } });
      expect(await ask({ name: "fixed", path: ["size"], code: "missing" })).toMatchObject({ changed: 0 });
    } finally {
      app?.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
