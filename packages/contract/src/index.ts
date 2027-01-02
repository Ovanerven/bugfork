// Shared contract between @bugfork/sdk (producer), the Bugfork service, the MCP server and the console.
// Changing this file changes every package: keep it stable.

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RequestRecord {
  method: HttpMethod;
  path: string;
  /** A name that was there more than once has all its values, in order. */
  query: Record<string, string | string[]>;
  /** Allowlisted, redacted headers only. Never authorization/cookie. */
  headers: Record<string, string>;
  body: unknown;
  /** Response status as observed in production (trail entries only). */
  status?: number;
  /** ISO timestamp. */
  at: string;
}

export interface CapsuleError {
  name: string;
  message: string;
  stack: string;
  /** sha1 hex of `${name}|${firstInAppFrame}` where firstInAppFrame = "relative/file.ts:functionName". */
  fingerprint: string;
}

export interface RedactionReport {
  policy: "default-v1" | string;
  /** Dotted field paths, e.g. "state.tables.tenants[].currency". */
  kept: string[];
  pseudonymised: string[];
  dropped: string[];
}

export interface BundleV1 {
  version: 1;
  /** "cap_" + ulid */
  id: string;
  createdAt: string;
  app: { name: string; commit: string; runtime: string };
  error: CapsuleError;
  trigger: RequestRecord;
  /** Earlier requests of the same session/tenant, oldest first, max 20, redacted. */
  trail: RequestRecord[];
  state: {
    /** Rows per table, only those linked to the failing tenant/user. */
    tables: Record<string, Record<string, unknown>[]>;
    flags: Record<string, unknown>;
    /** Non-secret config only. */
    config: Record<string, unknown>;
  };
  redaction: RedactionReport;
  /**
   * The runtime conditions around the app (optional, v1-compatible). Bugs often live here, not in the code:
   * e.g. the same Postgres major on Debian 12 vs 13 accepts vs rejects legacy timezone names.
   * The builder uses `services[].image` to recreate each dependency exactly.
   */
  environment?: {
    services: {
      name: string;               // "postgres"
      image?: string;             // exact image the builder should use, e.g. "postgres:17.12-trixie"
      version?: string;           // e.g. output of `select version()`
      facts?: Record<string, string>; // e.g. { tzdata: "2025b", os: "debian 13", timezoneAliases: "absent" }
    }[];
    app?: { image?: string; node?: string; os?: string };
    /** Limits the app really has in production (cgroup before host). */
    machine?: { cpus?: number; memoryMiB?: number; arch?: "x64" | "arm64" };
  };
  trace: { source: "sentry" | "posthog" | "otel" | "cloudflare" | "lambda" | "none"; id?: string };
  /** Hashed subject ids (HMAC) for GDPR erasure lookup. */
  subjects: string[];
  /** base64 HMAC-SHA256 over the canonical JSON of the bundle without this field. */
  signature: string;
}

/** Replay contract every capsule-ready app implements when CAPSULE_MODE=replay. */
export const REPLAY = {
  /** POST, header `x-capsule-token`, body: BundleV1["state"]. Resets DB to exactly these rows. */
  seedPath: "/__capsule/seed",
  /** GET, returns { ok: true, commit } once the app is ready. */
  healthPath: "/__capsule/health",
  tokenHeader: "x-capsule-token",
  /** Response header the app sets on 5xx in replay mode with the error fingerprint. */
  fingerprintHeader: "x-capsule-fingerprint",
} as const;

export type CapsuleStatus =
  | "received"
  | "building"
  | "booting"
  | "seeding"
  | "replaying"
  | "reproduced"
  | "not-reproduced"
  | "captured"
  | "failed"
  | "expired";

/** One step of the reproduce pipeline, with real wall-clock timings for the console/video. */
export interface TimelineStep {
  step: "ingest" | "image" | "boot" | "seed" | "replay" | "verify" | "capture" | "control" | "diagnose" | "neighbours" | "space" | "fork" | "reset";
  startedAt: string;
  ms: number;
  ok: boolean;
  detail?: string;
}

export interface CodePlace { file: string; line: number; function: string; code?: string }

/** The same request sent again, without a restart, after it worked. */
export interface Again {
  /** What requests 2 and 3 answered. 0: no answer. */
  statuses: number[];
  /** The first of them that gave the original error again. */
  errorOn?: number;
  ms: number;
}

/** Where the failure starts and which value causes it, found by comparing and changing forks. No model is used. */
export interface Diagnosis {
  /** The first error that only the failing copy throws. Often earlier than the one the customer saw. */
  error: { name: string; message: string };
  where: CodePlace;
  /** The lines that led there, the closest first. */
  frames: (CodePlace & {
    /** Whether the working copy came by this line too. */
    reached: boolean;
    differences: { variable: string; failing: string; working: string }[];
    variables?: Record<string, string>;
  })[];
  /** Which copy worked. Without one there is nothing to compare, and only the place is known. */
  comparedWith?: "dev-environment" | "no-history";
  node: { failing: string; working?: string };
  /** The line on which the machine was saved, with the request half done. */
  paused?: CodePlace & { ms: number; saveMs: number };
  /** One fork each: this variable got the working copy's value, and the request went on. */
  tries: (CodePlace & { variable: string; failing: string; working: string; status: number; fixed: boolean; sameAnswer?: boolean; again?: Again; forkMs: number; ms: number })[];
  /** The fork in which nothing was changed. */
  untouched?: { status: number; sameError: boolean; forkMs: number; ms: number };
  /**
   * The change that was enough to make the same request work. `sameAnswer`: it then answered exactly what the working
   * copy answers. False: it only avoided the error. Left out when there was no working copy to ask.
   * `again`: whether it also works for the next requests. Left out when that could not be checked.
   */
  cause?: CodePlace & { variable: string; failing: string; working: string; sameAnswer?: boolean; again?: Again };
  /** When memory is the cause: the same paused request in a fork of each size, from production's to the developer's. */
  sizes?: { memoryMiB: number; status: number; works: boolean; ms: number }[];
  /** Why not everything was tried. What was found before that is still here. */
  incomplete?: string;
  ms: number;
}

/**
 * The same request with every other value of one kind, such as every time zone. A value is affected only when it fails
 * in production's environment and works in the developer's, both times it was sent.
 */
export interface Neighbours {
  /** Where the value is in the request, e.g. "query.timezone". */
  fields: string[];
  kind: "time zone" | "locale" | "country";
  reported: string;
  /** Values the installed software knows, and how many of them were sent. Fewer is a sample. */
  known: number;
  tested: number;
  /** The affected values, the reported one first. Empty when `incomplete` is there. */
  affected: string[];
  /** Of those, how many fail with another error than the reported one. */
  otherError: number;
  /** Not counted: they fail in the developer's environment too, or answered differently the second time. */
  failInBoth: number;
  unstable: number;
  /** Why nothing can be said. */
  incomplete?: string;
  /** All of this in one sentence. */
  summary: string;
  ms: number;
}

/** The affected values, sent to a fork that holds a fix. */
export interface NeighboursAfterFix { fields: string[]; kind: Neighbours["kind"]; affected: number; tested: number; stillFail: string[] }

/** The failure with one thing changed: a part left out, or another machine. */
export interface Variation {
  layer: "request" | "data" | "settings" | "machine" | "version";
  /** Never holds a value from the request or a row: those can be private. */
  what: string;
  /** "works": this part matters. "same-error": it does not. "other": it failed in another way, which says nothing. */
  outcome: "same-error" | "works" | "other" | "not-run";
  status?: number;
  detail?: string;
  ms: number;
}

/** What the failure depends on, and where else it happens. */
export interface Space {
  tried: Variation[];
  /** Parts there was no time for. */
  skipped: number;
  incomplete?: string;
  forks: number;
  ms: number;
}

export interface CapsuleRecord {
  id: string;
  status: CapsuleStatus;
  bundle: BundleV1;
  /** Virtax point id once captured. */
  pointId?: string;
  /** Fingerprint observed on replay. */
  reproducedFingerprint?: string;
  timeline: TimelineStep[];
  /** Failures with the same app, commit, fingerprint and environment that this capsule stands for. */
  occurrences?: { count: number; firstAt: string; lastAt: string };
  /** The environment the replay VM really got, which can differ from the recorded one: see `notes`. */
  matched?: { image: string; services: string[]; cpus: number; memoryMiB: number; notes?: string[] };
  /** What the failure depends on, from control runs after it was reproduced. */
  needs?: {
    verdict: "environment" | "history" | "not-isolated";
    controls: { name: "dev-environment" | "no-history"; reproduced: boolean; status: number; ms: number; detail?: string }[];
  };
  diagnosis?: Diagnosis;
  /** Who else has this problem. Left out when the request holds no value of a known kind. */
  neighbours?: Neighbours[];
  space?: Space;
  forks: { machineId: string; createdAt: string; by: string; purpose: "human" | "agent" }[];
  expiresAt: string;
}

export interface AuditEntry {
  at: string;
  actor: string;
  action: "ingest" | "reproduce" | "fork" | "open" | "exec" | "write" | "reset" | "purge" | "expire";
  capsuleId?: string;
  detail?: string;
}
