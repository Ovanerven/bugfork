import type { Bugfork, RequestScope } from "../types.ts";
import { fetchRecord, identity, type HttpOptions } from "./http.ts";

interface ExecutionContext { waitUntil(task: Promise<unknown>): void }

export function withBugfork<Env, C extends ExecutionContext = ExecutionContext>(
  bugfork: Bugfork,
  handler: (request: Request, env: Env, ctx: C) => Response | Promise<Response>,
  options: HttpOptions<Request> = {},
) {
  return async (request: Request, env: Env, ctx: C): Promise<Response> => {
    const record = fetchRecord(request);
    record.catch(() => {});
    const session = identity(request, options);
    const trace = { source: "cloudflare" as const, id: request.headers.get("cf-ray") ?? undefined };
    const scope: RequestScope = { context: () => ({ ...session, trigger: record, trace }) };
    try {
      const response = await bugfork.withRequest(scope, () => handler(request, env, ctx));
      if (!scope.captures) {
        ctx.waitUntil(record.then(trigger => {
          bugfork.withRequest(scope, () =>
            bugfork.recordRequest(session.sessionKey, { ...trigger, status: response.status }));
        }));
      }
      return response;
    } catch (error) {
      const capture = bugfork.withRequest(scope, () => bugfork.start(error));
      if (capture) ctx.waitUntil(capture.done);
      throw error;
    }
  };
}
