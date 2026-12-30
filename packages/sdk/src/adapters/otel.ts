import type { Capsule, CaptureContext } from "../types.ts";
import { exceptionContext } from "./http.ts";

interface Span {
  spanContext(): { traceId: string };
  events: readonly { name: string; attributes?: Record<string, unknown> }[];
}

/** Structurally implements OpenTelemetry SpanProcessor without requiring an OTel runtime. */
export class CapsuleSpanProcessor {
  private readonly capsule: Capsule;
  private readonly context?: (span: Span) => CaptureContext;
  private readonly pending = new Set<Promise<void>>();
  private closed = false;

  constructor(capsule: Capsule, context?: (span: Span) => CaptureContext) {
    this.capsule = capsule;
    this.context = context;
  }

  onStart() {}

  onEnd(span: Span) {
    if (this.closed) return;
    const event = span.events.find(e => e.name === "exception");
    if (!event) return;
    const task = this.captureException(span, event.attributes ?? {}).catch(() => {});
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task));
  }

  private async captureException(span: Span, attrs: Record<string, unknown>) {
    const id = span.spanContext().traceId;
    const error = new Error(String(attrs["exception.message"] ?? ""));
    error.name = String(attrs["exception.type"] ?? "Error");
    error.stack = String(attrs["exception.stacktrace"] ?? "");
    const ctx = this.context?.(span) ?? exceptionContext("otel", id);
    await this.capsule.capture(error, { ...ctx, trace: { source: "otel", id } });
  }

  async forceFlush() { await Promise.all(this.pending); }
  async shutdown() { this.closed = true; await this.forceFlush(); }
}
