import type { BundleV1, RequestRecord } from "@bugfork/contract";
import { AsyncLocalStorage } from "node:async_hooks";
import { ulid } from "ulid";
import { errorName, fingerprint, frames, hashSubject, sign } from "./crypto.ts";
import { machineFacts, type Machine } from "./machine.ts";
import { Redactor, sensitive } from "./redaction.ts";
import { Trails, type Entry } from "./trail.ts";
import type {
  Bugfork, BugforkOptions, Capture, CaptureContext, CaptureInput, Provider, RequestScope, Row, Tables,
} from "./types.ts";

export { fingerprint, hashSubject, sign, verify } from "./crypto.ts";
export type * from "./types.ts";
export type { BundleV1, RequestRecord, RedactionReport } from "@bugfork/contract";

export function createBugfork(options: BugforkOptions): Bugfork {
  const { ingestSecret, hmacKey, policy, appRoot = process.cwd(), timeoutMs = 3000 } = options;
  const { providerTimeoutMs = 2000, maxConcurrent = 4, maxPerMinute = 5 } = options;
  const scopes = new AsyncLocalStorage<RequestScope>();
  const running = new Set<Promise<unknown>>();
  // Per fingerprint: when bundles were started in the last minute, and the latest one.
  const recent = new Map<string, { times: number[]; latest: Capture }>();
  const reported = new WeakSet<object>();
  // The trail entry each request recorded. Sentry can capture after the response has gone out.
  const recorded = new WeakMap<RequestScope, { key: string; entry: Entry }>();
  const trails = new Trails(options.maxTrail, options.maxSessions);
  const providers = new Map<string, Provider<Tables>>();
  let environment: Provider<BundleV1["environment"]> | undefined;
  let machine: Machine | undefined;
  let flags: Provider<Row> = () => ({});
  let config: Provider<Row> = () => ({});

  function report(error: unknown) {
    if (error && typeof error === "object") reported.add(error);
    try {
      void Promise.resolve(options.onError?.(error)).catch(() => {});
    } catch { /* Diagnostics must never replace a host exception. */ }
  }

  function recordRequest(sessionKey: string, request: RequestRecord) {
    try {
      const redact = new Redactor(hmacKey, policy);
      const key = hashSubject(sessionKey, hmacKey);
      const entry = { request: redact.request(request, "trail[]"), report: redact.report() };
      trails.add(key, entry);
      const scope = scopes.getStore();
      if (scope) recorded.set(scope, { key, entry });
    } catch (error) { report(error); }
  }

  /** The task starts before this returns. The result settles within providerTimeoutMs. */
  function limited<T>(what: string, task: () => T | PromiseLike<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${what} timed out after ${providerTimeoutMs} ms`)), providerTimeoutMs);
      timer.unref?.();
      new Promise<T>(done => done(task())).then(resolve, reject).finally(() => clearTimeout(timer));
    });
  }

  /** Redacts each result as soon as it arrives, so later changes to live objects stay out. */
  function contribute<T, R>(what: string, provider: Provider<T>, ctx: CaptureContext, filter: (redact: Redactor, value: T) => R) {
    return limited(what, () => provider(ctx)).then(value => {
      const redact = new Redactor(hmacKey, policy);
      return { value: filter(redact, value), report: redact.report() };
    }).catch(err => { report(err); return undefined; });
  }

  function publicEnvironment(redact: Redactor, info: NonNullable<BundleV1["environment"]>): BundleV1["environment"] {
    // Only the contract's public metadata fields are implicit. Facts use normal policy rules.
    const metadata = new Redactor(hmacKey, { keep: [
      "environment.services.image", "environment.services.version",
      "environment.app.image", "environment.app.node", "environment.app.os",
    ] });
    const services = info.services.map(({ name, version, image, facts }) => {
      if (!/^[a-z0-9._-]{1,80}$/i.test(name) || sensitive(name)) throw new Error("Invalid service name");
      const path = "environment.services[]";
      const fields = metadata.object({ ...(image && { image }), ...(version && { version }) }, path);
      const safeFacts = facts && redact.object(facts, path + ".facts") as Record<string, string>;
      return { name, ...fields, ...(safeFacts && { facts: safeFacts }) };
    });
    const { cpus, memoryMiB, arch } = { ...machine, ...info.machine };
    const size = {
      ...(Number(cpus) > 0 && { cpus: Number(cpus) }), ...(Number(memoryMiB) > 0 && { memoryMiB: Number(memoryMiB) }),
      ...((arch === "x64" || arch === "arm64") && { arch }),
    };
    const result = { services, ...(info.app && { app: metadata.object(info.app, "environment.app") }),
      ...(Object.keys(size).length && { machine: size }) };
    redact.merge(metadata.report());
    return result;
  }

  // Not async on purpose: everything that must describe the moment of failure happens before it
  // returns, and unreadable input throws here instead of producing an id.
  function collect(error: unknown, input: CaptureInput, id: string, override?: BundleV1["trace"],
    cut?: { key: string; earlier: Entry[] }) {
    const redact = new Redactor(hmacKey, policy);
    const createdAt = new Date().toISOString();
    // Subsequent requests belong to a later capture.
    const key = hashSubject(input.sessionKey, hmacKey);
    const trail = (cut?.key === key ? cut.earlier : trails.read(key)).map(entry => {
      redact.merge(entry.report);
      return structuredClone(entry.request);
    });
    const subjects = [...new Set(input.subjectIds?.map(subject => hashSubject(subject, hmacKey)))];
    const rawName = errorName(error);
    const name = /^[\w.$-]+$/.test(rawName) && !sensitive(rawName) ? rawName : "Error";
    // An error message can contain arbitrary input. Only send it if explicitly allowed.
    const { message } = redact.object({ message: error instanceof Error ? error.message : String(error) }, "error");
    const stack = [name, ...frames(error, appRoot).filter(f => !sensitive(f) && !f.includes("@"))
      .map(f => "    at " + f)].join("\n");
    const failure = { name, message: typeof message === "string" ? message : "[redacted]",
      stack, fingerprint: fingerprint(error, appRoot) };
    const source = override ?? input.trace;
    const trace: BundleV1["trace"] = { source: source?.source ?? "none" };
    const traceId = source?.id;
    if (traceId && (/^[a-f0-9]{32}$/i.test(traceId) ||
        (/^[\w.:-]+$/.test(traceId) && !sensitive(traceId)))) trace.id = traceId;
    machine ??= machineFacts();
    const ownMachine = Object.keys(machine).length ? { services: [], machine } : undefined;
    const { name: appName, runtime, commit } = options.app;

    function withTrigger(raw: RequestRecord): Promise<Omit<BundleV1, "signature">> {
      const trigger = redact.request(raw, "trigger");
      const ctx: CaptureContext = { ...input, trigger: raw, ...(source && { trace: source }) };
      const tableResults = [...providers].map(([key, provider]) =>
        contribute("State provider " + key, provider, ctx, (r, value) => r.tables(value)));
      const flagResult = contribute("Flags provider", flags, ctx, (r, value) => r.object(value, "state.flags"));
      const configResult = contribute("Config provider", config, ctx, (r, value) => r.object(value, "state.config"));
      const environmentResult = environment &&
        contribute("Environment provider", environment, ctx, (r, info) => info && publicEnvironment(r, info));
      return (async () => {
        // Combined in registration order, so the output does not depend on which was fastest.
        const tables: Tables = Object.create(null);
        for (const result of await Promise.all(tableResults)) {
          if (!result) continue;
          redact.merge(result.report);
          for (const [table, data] of Object.entries(result.value)) tables[table] = (tables[table] ?? []).concat(data);
        }
        const [flagged, configured, described] = [await flagResult, await configResult, await environmentResult];
        for (const result of [flagged, configured, described]) if (result) redact.merge(result.report);
        const state = { tables, flags: flagged?.value ?? {}, config: configured?.value ?? {} };
        const known = described?.value ?? ownMachine;
        return {
          version: 1 as const, id, createdAt, app: { name: appName, runtime, commit }, error: failure, trigger,
          trail, state, ...(known && { environment: known }),
          redaction: redact.report(), trace, subjects,
        };
      })();
    }

    const { trigger } = input;
    return "then" in trigger ? limited("Reading the request body", () => trigger).then(withTrigger) : withTrigger(trigger);
  }

  async function deliver(unsigned: Omit<BundleV1, "signature">): Promise<BundleV1> {
    const bundle: BundleV1 = { ...unsigned, signature: sign(unsigned, ingestSecret) };
    try {
      if (Math.random() < (options.sample ?? 1)) {
        const response = await fetch(options.endpoint, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
          headers: { "content-type": "application/json", "x-capsule-signature": bundle.signature },
          body: JSON.stringify(bundle),
        });
        void response.body?.cancel().catch(() => {});
        if (!response.ok) throw new Error("Bugfork ingest returned HTTP " + response.status);
      }
    } catch (err) { report(err); }
    try { await limited("onBundle", () => options.onBundle?.(structuredClone(bundle))); }
    catch (err) { report(err); }
    return bundle;
  }

  function start(error: unknown, input?: CaptureInput, trace?: BundleV1["trace"]): Capture | undefined {
    try {
      // onError may forward our own errors to a tool that calls back here.
      if (error && typeof error === "object" && reported.has(error)) return undefined;
      const scope = scopes.getStore();
      if (!input && !scope) {
        throw new Error("No request in context, so this failure cannot be replayed. Nothing was sent.");
      }
      // Set before any limit applies: the request failed and must stay out of the trail.
      const captures = scope && (scope.captures ??= new Map());
      // Already in the trail: the capture came after the response. Take it out, and end the trail there.
      const own = scope && recorded.get(scope);
      const earlier = own && trails.cut(own.key, own.entry);
      const print = fingerprint(error, appRoot);
      const known = captures?.get(print);
      if (known) return known;
      const now = Date.now();
      const seen = recent.get(print);
      const times = seen?.times.filter(at => now - at < 60_000) ?? [];
      if (times.length >= maxPerMinute) {
        if (seen) captures?.set(print, seen.latest);
        return seen?.latest;
      }
      if (running.size >= maxConcurrent) throw new Error("Too many captures are running, so this one was skipped");
      const id = "cap_" + ulid();
      const done: Promise<BundleV1 | undefined> = collect(error, input ?? scope!.context(), id, trace,
        own && earlier && { key: own.key, earlier })
        .then(deliver)
        .catch(err => {
          report(err);
          if (recent.get(print)?.latest.id === id) recent.delete(print);
          return undefined;
        });
      const capture = { id, done };
      running.add(done);
      void done.then(() => running.delete(done));
      captures?.set(print, capture);
      recent.delete(print);
      recent.set(print, { times: [...times, now], latest: capture });
      if (recent.size > 256) recent.delete(recent.keys().next().value!);
      return capture;
    } catch (err) {
      report(err);
      return undefined;
    }
  }

  return {
    state(name, provider) { providers.set(name, provider); },
    environment(provider) { environment = provider; },
    flags(provider) { flags = provider; },
    config(provider) { config = provider; },
    recordRequest, start,
    withRequest: (scope, run) => scopes.run(scope, run),
    scope: () => scopes.getStore(),
    capture: async (error, input) => start(error, input)?.done,
    async flush() {
      // Provider timers do not keep the process alive, so hold it open while a shutdown waits.
      const hold = setInterval(() => {}, 1000);
      try { await Promise.all(running); }
      finally { clearInterval(hold); }
    },
  };
}
