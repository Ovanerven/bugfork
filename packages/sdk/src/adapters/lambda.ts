import type { Bugfork, CaptureInput, RequestScope } from "../types.ts";

/** context describes the HTTP request behind an event, which the SDK cannot guess. */
export function withBugfork<Event, Context extends { awsRequestId?: string }, Result>(
  bugfork: Bugfork,
  handler: (event: Event, context: Context) => Promise<Result> | Result,
  context: (event: Event, ctx: Context) => CaptureInput,
) {
  return async (event: Event, ctx: Context): Promise<Result> => {
    const scope: RequestScope = {
      context: () => ({ ...context(event, ctx), trace: { source: "lambda", id: ctx.awsRequestId } }),
    };
    try {
      return await bugfork.withRequest(scope, async () => handler(event, ctx));
    } catch (error) {
      bugfork.withRequest(scope, () => bugfork.start(error));
      throw error;
    } finally {
      // Lambda freezes after the invocation, so also wait for errors the handler caught itself.
      await bugfork.flush();
    }
  };
}
