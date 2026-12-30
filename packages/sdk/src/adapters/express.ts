import type { ErrorRequestHandler, Request, RequestHandler } from "express";
import type { Capsule } from "../types.ts";
import { httpRecord, identity, type HttpOptions } from "./http.ts";

function record(req: Request) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(key, String(value));
  }
  return httpRecord(req.method, req.originalUrl || req.url, headers, req.body ?? null);
}

export function express(capsule: Capsule, options: HttpOptions<Request> = {}) {
  const failed = new WeakSet<Request>();
  const middleware: RequestHandler = (req, res, next) => {
    res.once("finish", () => {
      if (failed.has(req)) return;
      try {
        const { sessionKey } = identity(req, options);
        capsule.recordRequest(sessionKey, { ...record(req), status: res.statusCode });
      } catch { /* A malformed URL or header must not interrupt response handling. */ }
    });
    next();
  };
  const errorMiddleware: ErrorRequestHandler = async (error, req, res, next) => {
    failed.add(req);
    try {
      const bundle = await capsule.capture(error, { ...identity(req, options), trigger: record(req) });
      res.locals.capsuleId = bundle.id;
    } catch { /* Preserve the original Express error even on malformed requests. */ }
    next(error);
  };
  return { middleware, errorMiddleware };
}
