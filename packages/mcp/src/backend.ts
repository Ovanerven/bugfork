import type { Again, AuditEntry, CapsuleRecord, NeighboursAfterFix } from "@bugfork/contract";
import { applyPatch, createTwoFilesPatch, parsePatch } from "diff";
import { posix } from "node:path";
import { demoCapsule, billingSource, isFixed } from "./demo.js";

type Purpose = "agent" | "human";
type Machine = { machineId: string };
type Result = { code: number; stdout: string; stderr: string };
type Replay = { status: number; fingerprint?: string; reproduced: boolean; body: unknown };
export type Verification = {
  /** The trigger answered 2xx or 3xx, the original fingerprint did not come back, and it is not another answer than a working copy's. */
  passed: boolean;
  reproduced: boolean;
  fingerprint?: string;
  status: number;
  answer?: {
    result: "same" | "different" | "not-compared";
    message: string;
    differences?: { field: string; got: string; working: string }[];
    leftOut?: string[];
    accepted?: true;
  };
  /** The same request twice more, without a restart. */
  again?: Again;
  ms: number;
  steps: { step: string; ms: number; status?: number; detail?: string }[];
  neighbours?: NeighboursAfterFix[];
};

export interface BugforkBackend {
  list(): Promise<CapsuleRecord[]>;
  show(id: string): Promise<CapsuleRecord>;
  fork(id: string, purpose: Purpose, by: string): Promise<Machine>;
  exec(machineId: string, argv: string[], timeoutSec?: number): Promise<Result>;
  read(machineId: string, path: string): Promise<{ content: string }>;
  write(machineId: string, path: string, content: string): Promise<{ ok: boolean }>;
  replay(machineId: string): Promise<Replay>;
  reset(machineId: string): Promise<Machine & { ms: number }>;
  diff(machineId: string): Promise<{ patch: string }>;
  /** Restarts the app on the code in the fork, seeds again and replays the trail and the trigger. */
  verify(machineId: string): Promise<Verification>;
  apply(machineId: string, patch: string): Promise<{ ok: boolean }>;
  close(machineId: string): Promise<void>;
  audit(): Promise<AuditEntry[]>;
}

function segment(id: string) {
  if (!id || id === "." || id === "..") throw new Error("Invalid id");
  return encodeURIComponent(id);
}

export class HttpBackend implements BugforkBackend {
  private base: string;
  private token: string;

  constructor(api = process.env.BUGFORK_API, token = process.env.BUGFORK_TOKEN) {
    if (!api || !token) throw new Error("Set BUGFORK_API and BUGFORK_TOKEN or use --fake");
    const url = new URL(api);
    if (!["http:", "https:"].includes(url.protocol) || url.search || url.hash || url.username || url.password)
      throw new Error("BUGFORK_API must be an HTTP(S) base URL");
    this.base = url.href.replace(/\/+$/, "");
    this.token = token;
  }

  private async request<T>(path: string, method = "GET", data?: unknown, timeoutSec = 60): Promise<T> {
    const response = await fetch(this.base + "/api/" + path, {
      method,
      redirect: "error",
      headers: {
        Authorization: "Bearer " + this.token,
        ...(data === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(timeoutSec * 1000),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null) as { error?: unknown } | null;
      const reason = typeof error?.error === "string" ? error.error.slice(0, 300) : response.statusText;
      throw new Error(`Bugfork API ${response.status}: ${reason}`);
    }
    if (method === "DELETE") {
      await response.body?.cancel();
      return undefined as T;
    }
    return await response.json() as T;
  }

  list() { return this.request<CapsuleRecord[]>("capsules"); }
  show(id: string) { return this.request<CapsuleRecord>("capsules/" + segment(id)); }
  fork(id: string, purpose: Purpose, by: string) {
    return this.request<Machine>(`capsules/${segment(id)}/forks`, "POST", { purpose, by });
  }
  exec(id: string, argv: string[], timeoutSec?: number) {
    return this.request<Result>(`forks/${segment(id)}/exec`, "POST", { argv, timeoutSec }, (timeoutSec ?? 60) + 10);
  }
  read(id: string, path: string) {
    return this.request<{ content: string }>(`forks/${segment(id)}/files?path=${encodeURIComponent(path)}`);
  }
  write(id: string, path: string, content: string) {
    return this.request<{ ok: boolean }>(`forks/${segment(id)}/files`, "PUT", { path, content });
  }
  replay(id: string) { return this.request<Replay>(`forks/${segment(id)}/replay`, "POST"); }
  reset(id: string) { return this.request<Machine & { ms: number }>(`forks/${segment(id)}/reset`, "POST"); }
  diff(id: string) { return this.request<{ patch: string }>(`forks/${segment(id)}/diff`); }
  // Restart, health, seed and every request: allow far longer than one call.
  verify(id: string) { return this.request<Verification>(`forks/${segment(id)}/verify`, "POST", undefined, 300); }
  apply(id: string, patch: string) { return this.request<{ ok: boolean }>(`forks/${segment(id)}/apply`, "POST", { patch }); }
  close(id: string) { return this.request<void>("forks/" + segment(id), "DELETE"); }
  audit() { return this.request<AuditEntry[]>("audit"); }
}

const sourcePath = "/app/src/billing.js";
function appPath(path: string) {
  const resolved = posix.resolve("/app", path);
  if (!resolved.startsWith("/app/")) throw new Error("Fake files must be under /app");
  return resolved;
}

export class FakeBackend implements BugforkBackend {
  private record = demoCapsule();
  private counter = 0;
  private files = new Map<string, Map<string, string>>();
  /** The billing source each fork's process has loaded: an edit counts only after a restart. */
  private loaded = new Map<string, string>();
  private log: AuditEntry[] = [
    { at: this.record.bundle.createdAt, actor: "ledgerly", action: "ingest", capsuleId: this.record.id },
    { at: this.record.timeline.at(-1)!.startedAt, actor: "service", action: "reproduce",
      capsuleId: this.record.id, detail: "Fingerprint matched" },
  ];

  constructor(options: { seedFork?: boolean } = {}) {
    if (options.seedFork) this.start("agent", "claude-code", "fork");
  }

  private check(id: string) {
    if (id !== this.record.id) throw new Error("Unknown capsule");
  }
  private machine(machineId: string) {
    const fork = this.record.forks.find(f => f.machineId === machineId);
    if (!fork) throw new Error("Unknown fork");
    return { ...fork, files: this.files.get(machineId)! };
  }
  private start(purpose: Purpose, by: string, action: "fork" | "reset") {
    const machineId = "vm_demo_" + ++this.counter;
    const createdAt = new Date().toISOString();
    this.files.set(machineId, new Map([[sourcePath, billingSource]]));
    this.loaded.set(machineId, billingSource);
    this.record.forks.push({ machineId, createdAt, by, purpose });
    const ms = action === "fork" ? 96 : 91;
    this.record.timeline.push({ step: action, startedAt: createdAt, ms, ok: true, detail: machineId });
    this.log.push({ at: createdAt, actor: by, action, capsuleId: this.record.id, detail: machineId });
    return { machineId, ms };
  }
  async list() { return [structuredClone(this.record)]; }
  async show(id: string) { this.check(id); return structuredClone(this.record); }
  async audit() { return structuredClone(this.log); }
  async fork(id: string, purpose: Purpose, by: string) {
    this.check(id);
    return { machineId: this.start(purpose, by, "fork").machineId };
  }
  async read(id: string, path: string) {
    const content = this.machine(id).files.get(appPath(path));
    if (content === undefined) throw new Error("File not found");
    return { content };
  }
  async write(id: string, path: string, content: string) {
    const vm = this.machine(id);
    vm.files.set(appPath(path), content);
    this.log.push({ at: new Date().toISOString(), actor: vm.by, action: "write", capsuleId: this.record.id, detail: path });
    return { ok: true };
  }
  async exec(id: string, argv: string[], _timeoutSec?: number): Promise<Result> {
    const vm = this.machine(id);
    this.log.push({ at: new Date().toISOString(), actor: vm.by, action: "exec", capsuleId: this.record.id, detail: argv[0] });
    // Simulation only. Never invoke a local shell or execute a file written by a client.
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
    switch (argv[0]) {
      case "pwd": return ok("/app\n");
      case "ls": return ok([...vm.files.keys()].join("\n") + "\n");
      case "cat": return ok((await this.read(id, argv[1] ?? "")).content);
      case "curl": return { code: 6, stdout: "", stderr: "Could not resolve host (egress disabled in demo)" };
      default: return { code: 127, stdout: "", stderr: "Fake commands: pwd, ls, cat, curl" };
    }
  }
  async replay(id: string): Promise<Replay> {
    this.machine(id);
    return this.answer(this.loaded.get(id)!);
  }
  private answer(source: string): Replay {
    if (isFixed(source))
      return { status: 200, reproduced: false, body: { currency: "JPY", total: 850 } };
    const { error } = this.record.bundle;
    return { status: 500, reproduced: true, fingerprint: error.fingerprint, body: { error: error.name, message: error.message } };
  }
  async diff(id: string) {
    let patch = "";
    for (const [path, content] of this.machine(id).files) {
      const original = path === sourcePath ? billingSource : undefined;
      const name = path.slice("/app/".length);
      if (content !== original)
        patch += createTwoFilesPatch(original === undefined ? "/dev/null" : "a/" + name, "b/" + name, original ?? "", content);
    }
    return { patch };
  }
  async verify(id: string): Promise<Verification> {
    const vm = this.machine(id);
    const source = vm.files.get(sourcePath)!;
    this.loaded.set(id, source);
    const got = this.answer(source);
    const passed = got.status >= 200 && got.status < 400 && !got.reproduced;
    const { trail, trigger } = this.record.bundle;
    this.log.push({ at: new Date().toISOString(), actor: vm.by, action: "exec", capsuleId: this.record.id,
      detail: `verify ${id} ${passed ? "passed" : "failed"}` });
    return {
      passed, reproduced: got.reproduced, ...(got.fingerprint ? { fingerprint: got.fingerprint } : {}), status: got.status,
      ...(passed ? { again: { statuses: [got.status, got.status], ms: 60 } } : {}), ms: passed ? 700 : 640,
      steps: [
        { step: "restart", ms: 410 }, { step: "health", ms: 20 }, { step: "seed", ms: 42 },
        ...trail.map(r => ({ step: "trail", ms: 28, status: 200, detail: `${r.method} ${r.path} 200` })),
        { step: "trigger", ms: 30, status: got.status, detail: `${trigger.method} ${trigger.path} ${got.status}` },
        ...(passed ? [2, 3] : []).map(n => ({ step: "again", ms: 30, status: got.status, detail: `request ${n}: ${trigger.method} ${trigger.path} ${got.status}` })),
      ],
    };
  }
  async apply(id: string, patch: string) {
    const vm = this.machine(id);
    const next = new Map(vm.files);
    for (const file of parsePatch(patch)) {
      const name = file.newFileName?.replace(/^b\//, "");
      if (!name || !file.hunks.length) throw new Error("Patch does not apply: not a unified diff");
      const path = appPath(name);
      const original = file.oldFileName === "/dev/null" ? "" : next.get(path);
      const content = original === undefined ? false : applyPatch(original, file);
      if (content === false) throw new Error("Patch does not apply to " + name);
      next.set(path, content);
    }
    this.files.set(id, next);
    this.log.push({ at: new Date().toISOString(), actor: vm.by, action: "write", capsuleId: this.record.id, detail: "apply patch" });
    return { ok: true };
  }
  async reset(id: string) {
    const { purpose, by } = this.machine(id);
    await this.close(id);
    return this.start(purpose, by, "reset");
  }
  async close(id: string) {
    this.machine(id);
    this.files.delete(id);
    this.loaded.delete(id);
    this.record.forks = this.record.forks.filter(f => f.machineId !== id);
  }
}
