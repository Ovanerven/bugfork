import type { ErrorRequestHandler, Request, RequestHandler } from "express";
import type { Bugfork, RequestScope } from "../types.ts";
import { httpRecord, identity, settle, type HttpOptions } from "./http.ts";

function record(req: Request, at: string) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(key, String(value));
  }
  return { ...httpRecord(req.method, req.originalUrl || req.url, headers, req.body ?? null), at };
}

export function express(bugfork: Bugfork, options: HttpOptions<Request> = {}) {
  const scopes = new WeakMap<Request, RequestScope>();

  function scopeFor(req: Request): RequestScope {
    let scope = scopes.get(req);
    if (!scope) {
      const at = new Date().toISOString();
      // Evaluated at capture time: the session and req.body may be set after this middleware ran.
      scopes.set(req, scope = { context: () => ({ ...identity(req, options), trigger: record(req, at) }) });
    }
    return scope;
  }

  const middleware: RequestHandler = (req, res, next) => {
    const scope = scopeFor(req);
    const at = new Date().toISOString();
    res.once("finish", () => {
      if (scope.captures) return;
      try {
        const { sessionKey } = identity(req, options);
        bugfork.withRequest(scope, () =>
          bugfork.recordRequest(sessionKey, { ...record(req, at), status: res.statusCode }));
      } catch { /* A malformed URL or header must not interrupt response handling. */ }
    });
    bugfork.withRequest(scope, () => next());
  };
  const errorMiddleware: ErrorRequestHandler = (error, req, res, next) => {
    let wait: Promise<unknown> | undefined;
    try {
      // Entered again by hand, in case a callback lost the async context.
      const capture = bugfork.withRequest(scopeFor(req), () => bugfork.start(error));
      if (capture) res.locals.capsuleId = capture.id;
      wait = settle(capture, options.waitUntil);
    } catch { /* Preserve the original Express error. */ }
    if (wait) return wait.then(() => next(error));
    next(error);
  };
  return { middleware, errorMiddleware };
}
