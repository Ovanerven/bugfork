import type { BundleV1, RequestRecord } from "@bugfork/contract";

export type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;
export interface CaptureContext {
  sessionKey: string;
  trigger: RequestRecord;
  subjectIds?: readonly string[];
  trace?: BundleV1["trace"];
}
/** What capture needs. The trigger may still be reading its body. */
export type CaptureInput = Omit<CaptureContext, "trigger"> & { trigger: RequestRecord | Promise<RequestRecord> };
export interface RequestScope {
  context: () => CaptureInput;
  /** Set by the SDK, by fingerprint. Present means this request failed. */
  captures?: Map<string, Capture>;
}
export interface Capture {
  id: string;
  /** Never rejects. Undefined when nothing could be captured. */
  done: Promise<BundleV1 | undefined>;
}
export type Provider<T> = (ctx: CaptureContext) => T | Promise<T>;
export interface Policy {
  keep?: readonly string[];
  remapIds?: boolean;
  forbiddenTables?: readonly string[];
}
export interface BugforkOptions {
  app: BundleV1["app"];
  endpoint: string;
  ingestSecret: string;
  hmacKey: string;
  policy?: Policy;
  appRoot?: string;
  maxTrail?: number;
  maxSessions?: number;
  timeoutMs?: number;
  /** Limit for each provider, and for reading the trigger body. Default 2000. */
  providerTimeoutMs?: number;
  /** Captures running at once in this process. Further failures are reported and skipped. Default 4. */
  maxConcurrent?: number;
  /** Bundles per fingerprint per minute. Further failures get the latest capture's id. Default 5. */
  maxPerMinute?: number;
  /** Fraction of captures to POST. capture still resolves to a signed bundle. */
  sample?: number;
  onBundle?: (bundle: BundleV1) => unknown;
  onError?: (error: unknown) => unknown;
}
export interface Bugfork {
  state(name: string, provider: Provider<Tables>): void;
  /** Public runtime metadata only. Allowlist individual facts with environment.services.facts.<key>. */
  environment(provider: Provider<BundleV1["environment"]>): void;
  flags(provider: Provider<Row>): void;
  config(provider: Provider<Row>): void;
  recordRequest(sessionKey: string, request: RequestRecord): void;
  /** Makes scope the current request for everything run() starts. */
  withRequest<T>(scope: RequestScope, run: () => T): T;
  scope(): RequestScope | undefined;
  /** Fixes the request, error and trail, then returns at once. Never throws. */
  start(error: unknown, input?: CaptureInput, trace?: BundleV1["trace"]): Capture | undefined;
  capture(error: unknown, input?: CaptureInput): Promise<BundleV1 | undefined>;
  /** Waits for the captures that are running. */
  flush(): Promise<void>;
}
