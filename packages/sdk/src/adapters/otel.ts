import type { Bugfork, CaptureInput, RequestScope } from "../types.ts";

interface Span {
  spanContext(): { traceId: string };
  events: readonly { name: string; attributes?: Record<string, unknown> }[];
}

/** Structurally implements OpenTelemetry SpanProcessor without requiring an OTel runtime. */
export class BugforkSpanProcessor {
  private readonly bugfork: Bugfork;
  private readonly context?: (span: Span) => CaptureInput;
  private readonly scopes = new WeakMap<object, RequestScope>();
  private closed = false;

  constructor(bugfork: Bugfork, context?: (span: Span) => CaptureInput) {
    this.bugfork = bugfork;
    this.context = context;
  }

  // A span can end after its request's async context is gone, so remember it from the start.
  onStart(span: object) {
    const scope = this.bugfork.scope();
    if (scope) this.scopes.set(span, scope);
  }

  onEnd(span: Span) {
    if (this.closed) return;
    const event = span.events.find(e => e.name === "exception");
    if (!event) return;
    try {
      const attrs = event.attributes ?? {};
      const error = new Error(String(attrs["exception.message"] ?? ""));
      error.name = String(attrs["exception.type"] ?? "Error");
      error.stack = String(attrs["exception.stacktrace"] ?? "");
      const input = this.context?.(span);
      const start = () => this.bugfork.start(error, input, { source: "otel", id: span.spanContext().traceId });
      // The root HTTP span starts before the middleware, so it may only have a scope now.
      const scope = this.scopes.get(span) ?? this.bugfork.scope();
      if (scope) this.bugfork.withRequest(scope, start);
      else start();
    } catch { /* A span processor must not throw into the application. */ }
  }

  async forceFlush() { await this.bugfork.flush(); }
  async shutdown() { this.closed = true; await this.forceFlush(); }
}
