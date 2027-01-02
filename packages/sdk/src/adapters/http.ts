import { randomUUID } from "node:crypto";
import type { RequestRecord } from "@bugfork/contract";
import type { Capture } from "../types.ts";

export interface HttpOptions<T> {
  /** Use a trusted tenant/user identity. Without one requests are isolated. */
  sessionKey?: (request: T) => string;
  subjectIds?: (request: T) => readonly string[];
  /** Keeps the runtime alive for a capture that runs after the response. */
  waitUntil?: (task: Promise<unknown>) => void;
}

/**
 * Lets a capture finish. Returns a promise only when the adapter has to await it, because a
 * serverless runtime freezes after the response.
 */
export function settle(capture: Capture | undefined, waitUntil?: (task: Promise<unknown>) => void) {
  if (!capture) return;
  try {
    if (waitUntil) return void waitUntil(capture.done);
  } catch { /* No request to attach it to. Fall through. */ }
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) return capture.done;
}

export function identity<T>(request: T, options: HttpOptions<T>) {
  try {
    const sessionKey = options.sessionKey?.(request) || randomUUID();
    return { sessionKey, subjectIds: options.subjectIds?.(request) };
  } catch {
    return { sessionKey: randomUUID() };
  }
}

/** All the values of a name that is there more than once. Without a prototype, so that no name can reach one. */
function queryOf(params: URLSearchParams): RequestRecord["query"] {
  const query: RequestRecord["query"] = Object.create(null);
  for (const name of new Set(params.keys())) {
    const values = params.getAll(name);
    query[name] = values.length > 1 ? values : values[0]!;
  }
  return query;
}

export function httpRecord(method: string, url: string, headers: Headers, body: unknown): RequestRecord {
  const { pathname, searchParams } = new URL(url, "http://capsule.invalid");
  return {
    method: method as RequestRecord["method"], path: pathname, at: new Date().toISOString(),
    headers: Object.fromEntries(headers), query: queryOf(searchParams), body,
  };
}

export async function fetchRecord(request: Request) {
  const record = httpRecord(request.method, request.url, request.headers, null);
  if (!request.headers.get("content-type")?.includes("application/json")) return record;
  // Read only a bounded clone. The application still owns the original body.
  try {
    const reader = request.clone().body?.getReader();
    if (!reader) return record;
    const decoder = new TextDecoder();
    let json = "";
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 65536) {
        void reader.cancel().catch(() => {});
        return record;
      }
      json += decoder.decode(value, { stream: true });
    }
    record.body = JSON.parse(json + decoder.decode());
  } catch { /* Missing, malformed or already consumed bodies are omitted. */ }
  return record;
}
