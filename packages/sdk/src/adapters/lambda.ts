import type { Bugfork, CaptureContext } from "../types.ts";
import { exceptionContext } from "./http.ts";

export function withBugfork<Event, Context extends { awsRequestId?: string }, Result>(
  bugfork: Bugfork,
  handler: (event: Event, context: Context) => Promise<Result> | Result,
  context?: (event: Event, ctx: Context) => CaptureContext,
) {
  return async (event: Event, ctx: Context): Promise<Result> => {
    try { return await handler(event, ctx); }
    catch (error) {
      try {
        const input = context?.(event, ctx) ?? exceptionContext("lambda", ctx.awsRequestId);
        await bugfork.capture(error, { ...input, trace: { source: "lambda", id: ctx.awsRequestId } });
      } catch { /* Preserve the original invocation error. */ }
      throw error;
    }
  };
}
