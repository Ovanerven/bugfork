import type { BundleV1, RequestRecord } from "@bugfork/contract";
import { ulid } from "ulid";
import { errorName, fingerprint, frames, hashSubject, sign } from "./crypto.ts";
import { machineFacts, type Machine } from "./machine.ts";
import { Redactor, sensitive } from "./redaction.ts";
import { Trails } from "./trail.ts";
import type { Bugfork, BugforkOptions, CaptureContext, Provider, Row, Tables } from "./types.ts";

export { fingerprint, hashSubject, sign, verify } from "./crypto.ts";
export type * from "./types.ts";
export type { BundleV1, RequestRecord, RedactionReport } from "@bugfork/contract";

export function createBugfork(options: BugforkOptions): Bugfork {
  const { ingestSecret, hmacKey, policy, appRoot = process.cwd(), timeoutMs = 3000 } = options;
  const trails = new Trails(options.maxTrail, options.maxSessions);
  const providers = new Map<string, Provider<Tables>>();
  let environment: Provider<BundleV1["environment"]> | undefined;
  let machine: Machine | undefined;
  let flags: Provider<Row> = () => ({});
  let config: Provider<Row> = () => ({});

  function report(error: unknown) {
    try {
      void Promise.resolve(options.onError?.(error)).catch(() => {});
    } catch { /* Diagnostics must never replace a host exception. */ }
  }

  function recordRequest(sessionKey: string, request: RequestRecord) {
    try {
      const redact = new Redactor(hmacKey, policy);
      trails.add(hashSubject(sessionKey, hmacKey), {
        request: redact.request(request, "trail[]"), report: redact.report(),
      });
    } catch (error) { report(error); }
  }

  async function collect(error: unknown, ctx: CaptureContext): Promise<Omit<BundleV1, "signature">> {
    const redact = new Redactor(hmacKey, policy);
    // Snapshot before awaiting providers. Subsequent requests belong to a later capture.
    const trail = trails.read(hashSubject(ctx.sessionKey, hmacKey)).map(entry => {
      redact.merge(entry.report);
      return structuredClone(entry.request);
    });
    const trigger = redact.request(ctx.trigger, "trigger");
    const subjects = [...new Set(ctx.subjectIds?.map(id => hashSubject(id, hmacKey)))];
    const rawName = errorName(error);
    const name = /^[\w.$-]+$/.test(rawName) && !sensitive(rawName) ? rawName : "Error";
    // An error message can contain arbitrary input. Only send it if explicitly allowed.
    const { message } = redact.object({ message: error instanceof Error ? error.message : String(error) }, "error");
    const stack = [name, ...frames(error, appRoot).filter(f => !sensitive(f) && !f.includes("@"))
      .map(f => "    at " + f)].join("\n");
    const failure = { name, message: typeof message === "string" ? message : "[redacted]",
      stack, fingerprint: fingerprint(error, appRoot) };
    const trace: BundleV1["trace"] = { source: ctx.trace?.source ?? "none" };
    const traceId = ctx.trace?.id;
    if (traceId && (/^[a-f0-9]{32}$/i.test(traceId) ||
        (/^[\w.:-]+$/.test(traceId) && !sensitive(traceId)))) trace.id = traceId;

    async function read<T extends Row>(provider: Provider<T>, filter: (v: T) => T): Promise<T> {
      try { return filter(await provider(ctx)); }
      catch (err) { report(err); return {} as T; }
    }

    const tables: Tables = Object.create(null);
    for (const provider of providers.values()) {
      const rows = await read(provider, value => redact.tables(value));
      for (const [table, data] of Object.entries(rows)) tables[table] = (tables[table] ?? []).concat(data);
    }
    const state = {
      tables,
      flags: await read(flags, value => redact.object(value, "state.flags")),
      config: await read(config, value => redact.object(value, "state.config")),
    };
    machine ??= machineFacts();
    let runtimeInfo: BundleV1["environment"] = Object.keys(machine).length ? { services: [], machine } : undefined;
    try {
      const info = await environment?.(ctx);
      if (info) {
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
        runtimeInfo = { services, ...(info.app && { app: metadata.object(info.app, "environment.app") }),
          ...(Object.keys(size).length && { machine: size }) };
        redact.merge(metadata.report());
      }
    } catch (err) { report(err); }
    const { name: appName, runtime, commit } = options.app;
    return {
      version: 1, id: "cap_" + ulid(), createdAt: new Date().toISOString(),
      app: { name: appName, runtime, commit }, error: failure, trigger, trail, state,
      ...(runtimeInfo && { environment: runtimeInfo }), redaction: redact.report(), trace, subjects,
    };
  }

  async function capture(error: unknown, ctx: CaptureContext): Promise<BundleV1> {
    let bundle: BundleV1;
    try {
      const unsigned = await collect(error, ctx);
      bundle = { ...unsigned, signature: sign(unsigned, ingestSecret) };
    } catch (err) {
      // Fail closed on malformed host data (for example a throwing property getter).
      report(err);
      const now = new Date().toISOString();
      const fallback: BundleV1 = {
        version: 1, id: "cap_" + ulid(), createdAt: now, app: options.app,
        error: { name: "Error", message: "[redacted]", stack: "", fingerprint: fingerprint(null, appRoot) },
        trigger: { method: "GET", path: "/", at: now, query: {}, headers: {}, body: null },
        trail: [], state: { tables: {}, flags: {}, config: {} },
        redaction: { policy: "default-v1", kept: [], pseudonymised: [], dropped: ["capture"] },
        subjects: [], trace: { source: "none" }, signature: "",
      };
      fallback.signature = sign(fallback, ingestSecret);
      return fallback;
    }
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
    try { await options.onBundle?.(structuredClone(bundle)); }
    catch (err) { report(err); }
    return bundle;
  }

  return {
    state(name, provider) { providers.set(name, provider); },
    environment(provider) { environment = provider; },
    flags(provider) { flags = provider; },
    config(provider) { config = provider; },
    recordRequest, capture,
  };
}
