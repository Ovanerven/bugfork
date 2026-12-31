import type { Bugfork, CaptureInput } from "../types.ts";
import { settle } from "./http.ts";

interface Event {
  event_id?: string;
  tags?: Record<string, unknown>;
  exception?: { values?: Array<{ type?: string; value?: string }> };
}
interface Hint { originalException?: unknown }

/** Uses the request of an HTTP adapter. Pass context to supply the request yourself. */
export function beforeSend<E extends Event = Event, H extends Hint = Hint>(
  bugfork: Bugfork, context?: (event: E, hint: H) => CaptureInput,
) {
  return async <T extends E>(event: T, hint: H): Promise<T> => {
    try {
      const first = event.exception?.values?.[0];
      if (!hint.originalException && !first) return event;
      const error = hint.originalException ?? Object.assign(new Error(first?.value), { name: first?.type ?? "Error" });
      const capture = bugfork.start(error, context?.(event, hint), { source: "sentry", id: event.event_id });
      if (!capture) return event;
      event.tags = { ...event.tags, capsule_id: capture.id };
      await settle(capture);
    } catch { /* Always return the original event to Sentry. */ }
    return event;
  };
}
