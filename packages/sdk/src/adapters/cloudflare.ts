import type { Bugfork } from "../types.ts";
import { fetchRecord, identity, type HttpOptions } from "./http.ts";

interface ExecutionContext { waitUntil(task: Promise<unknown>): void }

export function withBugfork<Env, C extends ExecutionContext = ExecutionContext>(
  bugfork: Bugfork,
  handler: (request: Request, env: Env, ctx: C) => Response | Promise<Response>,
  options: HttpOptions<Request> = {},
) {
  return async (request: Request, env: Env, ctx: C): Promise<Response> => {
    const record = fetchRecord(request);
    const session = identity(request, options);
    try {
      const response = await handler(request, env, ctx);
      ctx.waitUntil(record.then(trigger => {
        bugfork.recordRequest(session.sessionKey, { ...trigger, status: response.status });
      }));
      return response;
    } catch (error) {
      ctx.waitUntil(record.then(trigger => bugfork.capture(error, {
        ...session, trigger, trace: { source: "cloudflare", id: request.headers.get("cf-ray") ?? undefined },
      })));
      throw error;
    }
  };
}
