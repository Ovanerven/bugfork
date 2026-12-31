import type { Bugfork, CaptureInput } from "../types.ts";

/** Returns a drop-in captureException with the client's original call signature. */
export function wrapCaptureException<Exception, Args extends unknown[], Result>(
  bugfork: Bugfork,
  client: { captureException: (error: Exception, ...args: Args) => Result },
  context?: (error: Exception, ...args: Args) => CaptureInput,
) {
  return (error: Exception, ...args: Args): Result => {
    try {
      const input = context?.(error, ...args);
      bugfork.start(error, input, { source: "posthog", id: input?.trace?.id });
    } catch { /* Telemetry must not interrupt the original call. */ }
    return client.captureException(error, ...args);
  };
}
