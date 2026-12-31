import type { Bugfork, CaptureContext } from "../types.ts";
import { exceptionContext } from "./http.ts";

interface Event {
  event_id?: string;
  tags?: Record<string, unknown>;
  exception?: { values?: Array<{ type?: string; value?: string }> };
}
interface Hint { originalException?: unknown }

export function beforeSend<E extends Event = Event, H extends Hint = Hint>(
  bugfork: Bugfork, context?: (event: E, hint: H) => CaptureContext,
) {
  return async <T extends E>(event: T, hint: H): Promise<T> => {
    try {
      const first = event.exception?.values?.[0];
      if (!hint.originalException && !first) return event;
      const error = hint.originalException ?? Object.assign(new Error(first?.value), { name: first?.type ?? "Error" });
      const ctx = context?.(event, hint) ?? exceptionContext("sentry", event.event_id);
      const bundle = await bugfork.capture(error, { ...ctx, trace: { source: "sentry", id: event.event_id } });
      event.tags = { ...event.tags, capsule_id: bundle.id };
    } catch { /* Always return the original event to Sentry. */ }
    return event;
  };
}
