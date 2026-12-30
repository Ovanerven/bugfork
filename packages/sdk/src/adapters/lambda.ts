import type { Capsule, CaptureContext } from "../types.ts";
import { exceptionContext } from "./http.ts";

export function withCapsule<Event, Context extends { awsRequestId?: string }, Result>(
  capsule: Capsule,
  handler: (event: Event, context: Context) => Promise<Result> | Result,
  context?: (event: Event, ctx: Context) => CaptureContext,
) {
  return async (event: Event, ctx: Context): Promise<Result> => {
    try { return await handler(event, ctx); }
    catch (error) {
      try {
        const input = context?.(event, ctx) ?? exceptionContext("lambda", ctx.awsRequestId);
        await capsule.capture(error, { ...input, trace: { source: "lambda", id: ctx.awsRequestId } });
      } catch { /* Preserve the original invocation error. */ }
      throw error;
    }
  };
}
