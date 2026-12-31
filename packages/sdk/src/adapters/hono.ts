import type { Context, ErrorHandler, MiddlewareHandler } from "hono";
import type { BundleV1 } from "@bugfork/contract";
import type { Bugfork } from "../types.ts";
import { fetchRecord, identity, type HttpOptions } from "./http.ts";

export interface HonoOptions extends HttpOptions<Context> {
  onError?: (error: Error, c: Context, bundle: BundleV1) => Response | Promise<Response>;
}

export function hono(bugfork: Bugfork, options: HonoOptions = {}) {
  const pending = new WeakMap<Context, ReturnType<typeof fetchRecord>>();

  const middleware: MiddlewareHandler = async (c, next) => {
    const record = fetchRecord(c.req.raw);
    pending.set(c, record);
    await next();
    if (!c.error) {
      const { sessionKey } = identity(c, options);
      bugfork.recordRequest(sessionKey, { ...await record, status: c.res.status });
    }
    pending.delete(c);
  };

  const onError: ErrorHandler = async (err, c) => {
    const trigger = await (pending.get(c) ?? fetchRecord(c.req.raw));
    const bundle = await bugfork.capture(err, { ...identity(c, options), trigger });
    if (options.onError) return options.onError(err, c, bundle);
    return c.json({ error: "Internal Server Error", capsuleId: bundle.id }, 500);
  };

  return { middleware, onError };
}
