import type { Context, ErrorHandler, MiddlewareHandler } from "hono";
import type { Bugfork, Capture, RequestScope } from "../types.ts";
import { fetchRecord, identity, settle, type HttpOptions } from "./http.ts";

export interface HonoOptions extends HttpOptions<Context> {
  /** capture is undefined when nothing was captured. Its bundle may still be on the way. */
  onError?: (error: Error, c: Context, capture: Capture | undefined) => Response | Promise<Response>;
}

type Scope = RequestScope & { record: ReturnType<typeof fetchRecord> };

/** Hono has executionCtx on Workers only, and the getter throws elsewhere. */
function workerWaitUntil(c: Context) {
  try {
    const ctx = c.executionCtx;
    return (task: Promise<unknown>) => ctx.waitUntil(task);
  } catch {
    return undefined;
  }
}

export function hono(bugfork: Bugfork, options: HonoOptions = {}) {
  const scopes = new WeakMap<Context, Scope>();

  function scopeFor(c: Context): Scope {
    let scope = scopes.get(c);
    if (!scope) {
      const record = fetchRecord(c.req.raw);
      record.catch(() => {});
      // Evaluated at capture time: the session may be set after this middleware ran.
      scopes.set(c, scope = { record, context: () => ({ ...identity(c, options), trigger: record }) });
    }
    return scope;
  }

  const middleware: MiddlewareHandler = async (c, next) => {
    const scope = scopeFor(c);
    await bugfork.withRequest(scope, next);
    if (!c.error && !scope.captures) {
      const { sessionKey } = identity(c, options);
      const request = { ...await scope.record, status: c.res.status };
      bugfork.withRequest(scope, () => bugfork.recordRequest(sessionKey, request));
    }
  };

  const onError: ErrorHandler = async (err, c) => {
    let capture: Capture | undefined;
    try {
      capture = bugfork.withRequest(scopeFor(c), () => bugfork.start(err));
      await settle(capture, options.waitUntil ?? workerWaitUntil(c));
    } catch { /* The app's error response comes first. */ }
    if (options.onError) return options.onError(err, c, capture);
    return c.json({ error: "Internal Server Error", capsuleId: capture?.id }, 500);
  };

  return { middleware, onError };
}
