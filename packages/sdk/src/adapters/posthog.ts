import type { Capsule, CaptureContext } from "../types.ts";
import { exceptionContext } from "./http.ts";

/** Returns a drop-in captureException with the client's original call signature. */
export function wrapCaptureException<Exception, Args extends unknown[], Result>(
  capsule: Capsule,
  client: { captureException: (error: Exception, ...args: Args) => Result },
  context?: (error: Exception, ...args: Args) => CaptureContext,
) {
  return (error: Exception, ...args: Args): Result => {
    try {
      const ctx = context?.(error, ...args) ?? exceptionContext("posthog");
      void capsule.capture(error, { ...ctx, trace: { source: "posthog", id: ctx.trace?.id } })
        .catch(() => {});
    } catch { /* Telemetry must not interrupt the original call. */ }
    return client.captureException(error, ...args);
  };
}
