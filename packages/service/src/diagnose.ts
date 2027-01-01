// Finds where a reproduced failure starts and which value causes it, without a model. Every step runs in forks:
//  1. Send the same request to the copy that fails and to a copy that works, with the debugger on.
//     The first error that only the failing copy throws is where it goes wrong.
//  2. Stop both copies on the lines that led there and compare their variables.
//  3. Pause the failing copy on such a line and save the whole machine while the request hangs there.
//  4. Fork it once per difference, give one variable the value of the working copy, and let the request finish.
//     One more fork is left alone. When only the changed one works, that value is the cause.
//  5. In a fork where it worked, send the same request twice more: some values are made wrong again by every request.
// The idea is delta debugging on program state (Zeller, "Isolating Cause-Effect Chains from Computer Programs", 2002).
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Again, type BundleV1, type Diagnosis } from "@bugfork/contract";
import { guestRequest, replayRequest } from "./guest.ts";
import { Limiter } from "./limiter.ts";
import type { Vm } from "./vm.ts";

const PROBE = readFileSync(new URL("probe.cjs", import.meta.url), "utf8");
const OUT = "/tmp/bugfork-probe";
const TRACE_SEC = 60;
/** The name of the one candidate that is not a variable. */
const MEMORY = "the machine's memory";
/** Variables tried per line, and lines tried. */
const MAX_TRIES = 5, MAX_LINES = 3;
/** Sizes between production's memory and the developer's. */
const MAX_SIZES = 6;
/** Requests after one that worked. */
export const AGAIN = 2;
/** What the probe calls a key that is not there, and how it writes undefined inside an object. */
const MISSING = "missing", UNDEFINED = "\0undefined";

interface Value { text: string; code?: string }
interface Raw { url: string; line: number; column: number }
interface Frame { file: string; line: number; function: string; code?: string; raw: Raw; variables?: Record<string, Value> }
interface Event { place?: number; visit?: number; error?: { name: string; message: string }; frames: Frame[] }
interface Probed { failed?: string; node: string; ms: number; answer?: { status: number; fingerprint?: string; body: string; hash?: string }; events: Event[]; visits: number[]; changed?: number }
interface Change { name: string; path: string[]; code: string }
interface Difference extends Change { from: string; to: string; memory?: number }

/** A machine just before the failing request: a point, and the requests that still have to be sent. */
export interface Start { pointId: string; trail: BundleV1["trail"] }

export interface Tools {
  vm: Vm;
  appPort: number;
  root: string;
  /** The machine's memory, and the developer's where that is more. */
  memory?: { from: number; to: number };
  /** Makes a fork and writes it down, so that it is removed whatever happens. */
  fork(pointId: string): Promise<string>;
  remove(machineId: string): Promise<void>;
  /** Saves a machine as a point and writes it down. */
  save(machineId: string): Promise<string>;
}

const worked = (p: Probed) => !!p.answer && p.answer.status >= 200 && p.answer.status < 400;
const signature = (e: Event) => [e.error?.name, e.frames[0]?.file, e.frames[0]?.function, e.frames[0]?.line].join("|");

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const asCode = (v: unknown) => (v === UNDEFINED ? "undefined" : JSON.stringify(v));
const parse = (code: string): unknown => { try { return JSON.parse(code); } catch { return undefined; } };
const short = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text);

// The bundle is redacted before it gets here, but a variable can also hold a setting from the app's own image.
const HIDDEN = "[hidden]";
const secretName = /pass|secret|token|key(?!board)|auth(?!or)|cookie|session|credential|dsn|private/i;
const secretValue = /eyJ[\w-]+\.[\w-]+\.[\w-]*|\b(?:sk|pk|rk|whsec)[_-][\w-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}|\bgh[a-z]_\w{20,}|\bgithub_pat_\w+|\bxox[a-z]-[\w-]+|\b(?:Bearer|Basic)\s+[^\s"]+|-----BEGIN [^-]*PRIVATE KEY-----[^"]*/gi;
const inUrl = /(\w:\/\/)[^\s\/@"]+@/g;
export const hideIn = (text: string) => text.replace(secretValue, HIDDEN).replace(inUrl, `$1${HIDDEN}@`);

/** A value as it may leave the machine: without what is secret by its name or its form. The forks use the real one. */
export function shown(name: string, text: string): string {
  if (secretName.test(name) && !["undefined", "null", MISSING].includes(text)) return HIDDEN;
  const value = parse(text);
  if (typeof value === "object" && value !== null) {
    return short(hideIn(JSON.stringify(value, (key, v: unknown) => (key && v !== null && v !== UNDEFINED && secretName.test(key) ? HIDDEN : v)).replaceAll(JSON.stringify(UNDEFINED), "undefined")));
  }
  // The debugger's summary of an object, such as `Config {url: "…", apiKey: "…"}`.
  return short(hideIn(text.replace(/([\w$-]+)(: )("(?:[^"\\]|\\.)*"?|[^,}\]]+)/g, (all, key: string, colon: string) => (secretName.test(key) ? `${key}${colon}${HIDDEN}` : all))));
}

/** A clock reading differs between any two runs, and is almost never the cause: tried last. */
const clock = (a: string, b: string) => {
  const [x, y] = [a, b].map((t) => (/^\d{13}$/.test(t) ? Number(t) : /^"\d{4}-\d\d-\d\dT/.test(t) ? Date.parse(t.slice(1, -1)) : NaN)) as [number, number];
  return Math.abs(x - y) < 3_600_000;
};

/** A key that holds undefined and one that is not there are the same to most code: tried late too. */
const nothing = (a: string, b: string) => [a, b].every((t) => t === "undefined" || t === MISSING);

/** The original error, and on which of the requests that followed one that worked. */
export const again = (answers: { status: number; fingerprint?: string }[], fingerprint: string, ms: number): Again => {
  const back = answers.findIndex((a) => a.fingerprint === fingerprint);
  return { statuses: answers.map((a) => a.status), ...(back < 0 ? {} : { errorOn: back + 2 }), ms };
};

/** What differs between the same variables in two runs, down to the field. Only what can be copied over. */
export function differences(broken: Record<string, Value>, working: Record<string, Value>): Difference[] {
  const found: Difference[] = [];
  const walk = (name: string, path: string[], from: Value, to: Value, found: Difference[]) => {
    if (from.code === to.code && from.text === to.text) return;
    const [a, b] = [from, to].map((v) => (v.code === undefined ? undefined : parse(v.code)));
    if (isObject(a) && isObject(b) && path.length < 4) {
      const inside: Difference[] = [];
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        // Bugfork's own headers, new for every request.
        if (key.startsWith("x-capsule")) continue;
        const at = (v: Record<string, unknown>): Value => { const code = Object.hasOwn(v, key) ? asCode(v[key]) : MISSING; return { text: code, code }; };
        walk(name, [...path, key], at(a), at(b), inside);
      }
      // Several fields that belong together: the whole object is a candidate too, and comes first.
      if (inside.filter((d) => d.path.length === path.length + 1 && !clock(d.from, d.to) && !nothing(d.from, d.to)).length > 1) found.push({ name, path, code: to.code!, from: from.text, to: to.text });
      found.push(...inside);
    } else if (to.code !== undefined) found.push({ name, path, code: to.code, from: from.text, to: to.text });
  };
  for (const name of Object.keys(broken)) if (name in working) walk(name, [], broken[name]!, working[name]!, found);
  const late = (d: Difference) => (clock(d.from, d.to) ? 2 : nothing(d.from, d.to) ? 1 : 0);
  return found.sort((a, b) => late(a) - late(b));
}

const label = (d: Pick<Change, "name" | "path">) => d.name + d.path.map((k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? `.${k}` : `[${JSON.stringify(k)}]`)).join("");
const where = ({ file, line, function: fn, code }: Frame) => ({ file, line, function: fn, ...(code ? { code } : {}) });

export async function diagnose(tools: Tools, bundle: BundleV1, failing: Start, working: (Start & { name: NonNullable<Diagnosis["comparedWith"]> }) | undefined): Promise<Diagnosis | undefined> {
  const { vm, appPort, root } = tools;
  const since = performance.now();
  const request = guestRequest(appPort, "trigger", bundle.trigger);
  const { method, url, headers, body } = request;
  // Two machines beside the services that run already.
  const two = new Limiter(2);

  async function start(id: string, ask: Record<string, unknown>): Promise<void> {
    await vm.writeFile(id, `${OUT}.cjs`, PROBE);
    await vm.writeFile(id, `${OUT}.json`, JSON.stringify({ request: { method, url, headers, body }, port: appPort, root, out: OUT, ...ask }));
    // On its own in the machine: it has to go on in every fork.
    await vm.exec(id, ["sh", "-c", `setsid node ${OUT}.cjs ${OUT}.json >${OUT}.log 2>&1 </dev/null &`]);
  }
  async function read<T>(id: string, file: string, orElse = OUT): Promise<T> {
    const wait = `n=0; while [ ! -f ${file} ] && [ ! -f ${orElse} ]; do sleep 0.02; n=$((n+1)); [ $n -gt ${TRACE_SEC * 40} ] && exit 1; done; cat ${file}`;
    const got = await vm.exec(id, ["sh", "-c", wait], { timeoutSec: TRACE_SEC + 15 });
    if (got.code !== 0) throw new Error(`the trace did not finish: ${got.stderr.slice(0, 200)}`);
    const value = JSON.parse(got.stdout) as T & { failed?: string };
    if (value.failed) throw new Error(`the trace failed: ${value.failed.slice(0, 300)}`);
    return value;
  }
  /** One request in a new fork, with the earlier ones sent first. */
  const trace = (from: Start, ask: Record<string, unknown>) => two.run(async () => {
    const id = await tools.fork(from.pointId);
    try {
      for (const earlier of from.trail) await replayRequest(vm, id, appPort, "trail", earlier);
      await start(id, ask);
      return await read<Probed>(id, OUT);
    } finally {
      await tools.remove(id);
    }
  });

  // 1. The first error that only the failing copy throws.
  const [bad, good] = await Promise.all([trace(failing, { throws: true }), working && trace(working, { throws: true })]);
  if (worked(bad)) return undefined; // The debugger got in the way: nothing can be said.
  const comparable = good && worked(good) ? good : undefined;
  const usual = new Set(comparable?.events.map(signature));
  const thrown = bad.events.filter((e) => e.error && e.frames.length && !usual.has(signature(e)));
  // With nothing to compare with, an error that the app always throws and handles cannot be told apart by its place.
  // Then it is the one that production reported: the same type, thrown below the first line of the recorded stack.
  const top = /^\s*at (.+):([^:\n]+)$/m.exec(bundle.error.stack);
  const reported = (e: Event) => e.error!.message.startsWith(bundle.error.name) && !!top && e.frames.some((f) => f.file.endsWith(`/${top[1]}`) && f.function === top[2]);
  const first = (comparable ? undefined : thrown.find(reported)) ?? thrown[0];
  if (!first) return undefined;
  const same = (a: Raw, b: Raw) => a.url === b.url && a.line === b.line && a.column === b.column;
  // A function that calls itself comes by one place more than once: the visit that failed is the last one.
  const lines = first.frames.filter((f, n, all) => all.findIndex((o) => same(o.raw, f.raw)) === n).slice(0, 6);
  const base: Diagnosis = {
    error: { name: first.error!.name, message: hideIn(first.error!.message) }, where: where(first.frames[0]!), frames: lines.map((f) => ({ ...where(f), reached: false, differences: [] })),
    tries: [], ms: 0, node: { failing: bad.node, ...(comparable ? { working: comparable.node } : {}) },
  };
  const done = (d: Diagnosis): Diagnosis => ({ ...d, ms: Math.round(performance.now() - since) });

  // 2. The variables on the lines that led there, on the same visit in both copies.
  const at = lines.map((f) => f.raw);
  const [badStops, goodStops] = await Promise.all([trace(failing, { at, throws: true }), comparable && trace(working!, { at })]);
  const end = badStops.events.findIndex((e) => e.error && signature(e) === signature(first));
  const before = end < 0 ? badStops.events : badStops.events.slice(0, end + 1);
  const stops = lines.map((_, n) => {
    const mine = before.filter((e) => e.place === n).at(-1);
    const other = mine && goodStops?.events.find((e) => e.place === n && e.visit === mine.visit);
    return { mine, other, differs: mine && other ? differences(mine.frames[0]!.variables ?? {}, other.frames[0]!.variables ?? {}) : [] };
  });
  base.frames.forEach((frame, n) => {
    const { mine, other, differs } = stops[n]!;
    frame.reached = !!other;
    frame.differences = differs.slice(0, 8).map((d) => ({ variable: label(d), failing: shown(label(d), d.from), working: shown(label(d), d.to) }));
    if (n === 0 && mine) frame.variables = Object.fromEntries(Object.entries(mine.frames[0]!.variables ?? {}).slice(0, 15).map(([k, v]) => [k, shown(k, v.text)]));
  });
  if (comparable) base.comparedWith = working!.name;

  // 3 and 4. From the line closest to the error outwards, until one change makes the request work.
  // The machine itself is a candidate too: a running copy can get more memory while the request hangs.
  const memory: Difference[] = tools.memory ? [{ name: MEMORY, path: [], code: "", from: `${tools.memory.from} MiB`, to: `${tools.memory.to} MiB`, memory: tools.memory.to }] : [];
  const tryable = stops.map((s, n) => ({ ...s, n })).filter((s) => s.mine && (s.differs.length || memory.length))
    .map((s, n) => ({ ...s, differs: n === 0 ? [...memory, ...s.differs] : s.differs })).filter((s) => s.differs.length).slice(0, MAX_LINES);
  try {
  for (const { n, mine, differs } of tryable) {
    const from = performance.now();
    const machine = await tools.fork(failing.pointId);
    let pointId: string;
    try {
      for (const earlier of failing.trail) await replayRequest(vm, machine, appPort, "trail", earlier);
      await start(machine, { at: [at[n]], hold: { visit: mine!.visit } });
      await read(machine, `${OUT}.held`);
      const saving = performance.now();
      pointId = await tools.save(machine);
      base.paused = { ...where(lines[n]!), ms: Math.round(saving - from), saveMs: Math.round(performance.now() - saving) };
    } finally {
      await tools.remove(machine);
    }
    const finish = (change?: Difference) => two.run(async () => {
      const begun = performance.now();
      const id = await tools.fork(pointId);
      const forkMs = Math.round(performance.now() - begun);
      try {
        if (change?.memory) await vm.grow(id, change.memory);
        await vm.writeFile(id, `${OUT}.part`, JSON.stringify({ set: change && !change.memory ? [{ name: change.name, path: change.path, code: change.code }] : [], again: change ? AGAIN : 0 }));
        await vm.exec(id, ["mv", `${OUT}.part`, `${OUT}.go`]);
        const got = await read<Probed>(id, OUT);
        const ms = Math.round(performance.now() - begun);
        // Only a fork that the change made work is asked again. Without those answers the first one still counts.
        const more = change && (change.memory || got.changed) && worked(got)
          ? await read<{ ms: number; answers: { status: number; fingerprint?: string }[] }>(id, `${OUT}.again`, `${OUT}.again`).catch(() => undefined) : undefined;
        return { got, forkMs, ms, again: more && again(more.answers, bundle.error.fingerprint, more.ms) };
      } finally {
        await tools.remove(id);
      }
    });
    /** How much memory is enough: the same paused request again, in one fork per whole GiB in between. */
    const sizes = async (enough: Difference): Promise<NonNullable<Diagnosis["sizes"]>> => {
      const from = tools.memory!.from, to = enough.memory!;
      const step = Math.ceil((to - from) / 1024 / (MAX_SIZES + 1)) * 1024;
      const found = [{ memoryMiB: from, status: base.untouched!.status, works: false, ms: base.untouched!.ms }];
      // One at a time: the host may not have room for two.
      for (let memory = from + step; memory < to; memory += step) {
        const run = await finish({ ...enough, memory }).catch(() => undefined);
        if (run) found.push({ memoryMiB: memory, status: run.got.answer?.status ?? 0, works: worked(run.got), ms: run.ms });
      }
      const last = base.tries.find((t) => t.variable === label(enough))!;
      return [...found, { memoryMiB: to, status: last.status, works: true, ms: last.ms }];
    };
    const chosen = differs.slice(0, MAX_TRIES);
    // A copy that grows goes last and alone: the host may not have room for it beside others.
    const [alone, ...same] = await Promise.all([finish(), ...chosen.filter((d) => !d.memory).map(finish)]);
    const runs = [];
    for (const d of chosen) {
      // A busy host can take too long to find the memory: once more, and then without this one.
      runs.push(d.memory ? await finish(d).catch(() => finish(d)).catch((error: unknown) => { base.incomplete = `${label(d)} was not tried: ${error instanceof Error ? error.message : error}`.slice(0, 300); }) : same.shift()!);
    }
    // Left alone it has to fail as before, or a working fork proves nothing.
    const fails = alone!.got.answer?.fingerprint === bundle.error.fingerprint;
    runs.forEach((run, i) => {
      const d = chosen[i]!;
      if (!run) return;
      base.tries.push({
        ...where(lines[n]!), variable: label(d), failing: shown(label(d), d.from), working: shown(label(d), d.to), status: run.got.answer?.status ?? 0,
        fixed: fails && (!!d.memory || !!run.got.changed) && worked(run.got),
        // No error is not enough: a wrong value can also avoid it.
        ...(comparable ? { sameAnswer: run.got.answer?.hash !== undefined && run.got.answer.hash === comparable.answer!.hash } : {}), ...(fails && run.again ? { again: run.again } : {}), forkMs: run.forkMs, ms: run.ms,
      });
    });
    base.untouched = { status: alone!.got.answer?.status ?? 0, sameError: fails, forkMs: alone!.forkMs, ms: alone!.ms };
    const fixed = base.tries.filter((t) => t.fixed);
    const exact = fixed.filter((t) => t.sameAnswer);
    // The smallest change that is enough, and the working copy's answer before any other.
    const cause = exact.length ? exact : fixed;
    if (cause.length) {
      const { file, line, function: fn, code, variable, failing: f, working: w, sameAnswer, again } = cause.sort((a, b) => b.variable.split(".").length - a.variable.split(".").length)[0]!;
      const grown = chosen.find((d) => d.memory && label(d) === variable);
      if (grown) base.sizes = await sizes(grown);
      return done({ ...base, cause: { file, line, function: fn, ...(code ? { code } : {}), variable, failing: f, working: w, ...(sameAnswer === undefined ? {} : { sameAnswer }), ...(again ? { again } : {}) } });
    }
  }
  } catch (error) {
    // What is known by now stays: where it goes wrong is worth having without the cause.
    base.incomplete = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  }
  return done(base);
}

