import type { BundleV1, RequestRecord } from "@bugfork/contract";

export type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;
export interface CaptureContext {
  sessionKey: string;
  trigger: RequestRecord;
  subjectIds?: readonly string[];
  trace?: BundleV1["trace"];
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
  capture(error: unknown, ctx: CaptureContext): Promise<BundleV1>;
}
