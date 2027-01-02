// Forks and the source machine have no egress and the service does not reach their network, so every
// request to the app is made by a small program run inside the machine with `exec`.
import { REPLAY, type BundleV1, type RequestRecord } from "@bugfork/contract";
import { failureClass, type Vm } from "./vm.ts";

/** Reads one request as JSON on stdin, sends it to the app, writes the answer as JSON. */
export const GUEST_SCRIPT = `
const i = JSON.parse(require("fs").readFileSync(0, "utf8"));
(async () => {
  const deadline = Date.now() + i.waitMs;
  for (;;) {
    try {
      const r = await fetch(i.url, { method: i.method, headers: i.headers, body: i.body, redirect: "manual", signal: AbortSignal.timeout(i.timeoutMs) });
      const body = await r.text();
      if (i.untilOk && !r.ok) throw new Error("HTTP " + r.status + " " + body.slice(0, 200));
      process.stdout.write(JSON.stringify({ status: r.status, headers: Object.fromEntries(r.headers), body: body.slice(0, 1000000) }));
      return;
    } catch (e) {
      if (Date.now() >= deadline) { process.stderr.write(String((e.cause && e.cause.message) || e.message)); process.exit(1); }
      await new Promise((done) => setTimeout(done, 100));
    }
  }
})();
`;

/** Sends many requests, one after the other, until the time is up. Writes one [status, fingerprint] per request made; 0 is no answer. */
export const MANY_SCRIPT = `
const i = JSON.parse(require("fs").readFileSync(0, "utf8"));
(async () => {
  const out = [], until = Date.now() + i.budgetMs;
  for (const q of i.requests) {
    if (Date.now() >= until) break;
    try {
      const r = await fetch(q.url, { method: q.method, headers: q.headers, body: q.body, redirect: "manual", signal: AbortSignal.timeout(q.timeoutMs) });
      await r.arrayBuffer();
      out.push([r.status, r.headers.get(i.header) || undefined]);
    } catch { out.push([0]); }
  }
  process.stdout.write(JSON.stringify(out));
})();
`;

export interface GuestRequest {
  role: "health" | "seed" | "trail" | "trigger";
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  /** Keep trying this long for an answer (health only). */
  waitMs: number;
  untilOk?: boolean;
}

export interface GuestResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export async function send(vm: Vm, machineId: string, request: GuestRequest): Promise<GuestResponse> {
  const ran = await vm.exec(machineId, ["node", "-e", GUEST_SCRIPT], {
    input: JSON.stringify(request),
    timeoutSec: Math.ceil((request.waitMs + request.timeoutMs) / 1000) + 5,
  });
  if (ran.code !== 0) throw new Error(`${request.method} ${new URL(request.url).pathname} inside the machine failed: ${ran.stderr.slice(0, 300) || `exit ${ran.code}`}`);
  return JSON.parse(ran.stdout) as GuestResponse;
}

export type Short = [status: number, fingerprint?: string];
export async function sendMany(vm: Vm, machineId: string, requests: GuestRequest[], budgetMs: number): Promise<Short[]> {
  const ran = await vm.exec(machineId, ["node", "-e", MANY_SCRIPT], {
    input: JSON.stringify({ requests, budgetMs, header: REPLAY.fingerprintHeader }),
    timeoutSec: Math.ceil((budgetMs + requests[0]!.timeoutMs) / 1000) + 5,
  });
  if (ran.code !== 0) throw new Error(`${requests.length} requests inside the machine failed: ${ran.stderr.slice(0, 300) || `exit ${ran.code}`}`);
  return JSON.parse(ran.stdout) as Short[];
}

const base = (port: number) => `http://127.0.0.1:${port}`;

export async function waitHealthy(vm: Vm, id: string, port: number, waitSec: number): Promise<{ commit?: string }> {
  const deadline = Date.now() + waitSec * 1000;
  for (;;) {
    try {
      const answer = await send(vm, id, {
        role: "health", method: "GET", url: base(port) + REPLAY.healthPath, headers: {},
        timeoutMs: 2_000, waitMs: Math.max(0, deadline - Date.now()), untilOk: true,
      });
      const health = parseBody(answer.body) as { ok?: boolean; commit?: string };
      if (health?.ok !== true) throw new Error(`health check did not answer ok: ${answer.body.slice(0, 200)}`);
      return health;
    } catch (error) {
      // The command itself can fail just after boot, before the machine takes commands. A removed machine never will.
      if (failureClass(error) === "missing" || Date.now() >= deadline) throw error;
      await new Promise((later) => setTimeout(later, 250));
    }
  }
}

export async function seed(vm: Vm, id: string, port: number, token: string, state: BundleV1["state"]): Promise<void> {
  const answer = await send(vm, id, {
    role: "seed", method: "POST", url: base(port) + REPLAY.seedPath,
    headers: { "content-type": "application/json", [REPLAY.tokenHeader]: token },
    body: JSON.stringify(state), timeoutMs: 30_000, waitMs: 0,
  });
  if (answer.status < 200 || answer.status > 299) {
    // The answer can hold a row, and this message reaches the agent: only the log gets it.
    console.error(`seed answered ${answer.status}: ${answer.body.slice(0, 200)}`);
    throw new Error(`seed answered ${answer.status}`);
  }
}

const DROPPED_HEADERS = new Set(["host", "content-length", "connection", "accept-encoding", "transfer-encoding", "expect", "upgrade", "keep-alive"]);

export function guestRequest(port: number, role: "trail" | "trigger", record: RequestRecord): GuestRequest {
  if (!record.path.startsWith("/")) throw new Error(`request path must start with "/": ${record.path}`);
  const url = new URL(base(port));
  url.pathname = record.path;
  for (const [key, value] of Object.entries(record.query ?? {})) {
    for (const one of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(one));
  }
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(record.headers ?? {})) {
    if (!DROPPED_HEADERS.has(key.toLowerCase())) headers[key.toLowerCase()] = value;
  }
  let body: string | undefined;
  if (record.body !== null && record.body !== undefined && record.method !== "GET") {
    const type = headers["content-type"];
    if (typeof record.body === "string" && type && !type.includes("json")) body = record.body;
    else {
      body = JSON.stringify(record.body);
      headers["content-type"] ??= "application/json";
    }
  }
  return { role, method: record.method, url: url.href, headers, ...(body !== undefined ? { body } : {}), timeoutMs: 30_000, waitMs: 0 };
}

export async function replayRequest(vm: Vm, id: string, port: number, role: "trail" | "trigger", record: RequestRecord): Promise<GuestResponse> {
  return send(vm, id, guestRequest(port, role, record));
}

export function parseBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}
