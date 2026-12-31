import type { BundleV1, CapsuleRecord, RequestRecord } from "@bugfork/contract";
import { CAPSULE_ID } from "./store.ts";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const request = (v: unknown): v is RequestRecord =>
  object(v) && METHODS.has(v.method as string) && typeof v.path === "string" && v.path.startsWith("/") && object(v.query) && object(v.headers);

/** What is wrong with the shape of a bundle, or undefined when it can be replayed. */
export function invalidBundle(v: unknown): string | undefined {
  if (!object(v) || v.version !== 1) return "not a version 1 bundle";
  if (typeof v.id !== "string" || !CAPSULE_ID.test(v.id)) return "id";
  if (typeof v.createdAt !== "string" || Number.isNaN(Date.parse(v.createdAt))) return "createdAt";
  if (!object(v.app) || typeof v.app.name !== "string" || typeof v.app.commit !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(v.app.commit)) return "app";
  if (!object(v.error) || typeof v.error.name !== "string" || typeof v.error.fingerprint !== "string" || !v.error.fingerprint) return "error";
  if (!request(v.trigger)) return "trigger";
  if (!Array.isArray(v.trail) || v.trail.length > 20 || !v.trail.every(request)) return "trail";
  if (!object(v.state) || !object(v.state.tables)) return "state";
  if (!object(v.redaction) || !object(v.trace)) return "redaction/trace";
  if (!Array.isArray(v.subjects) || !v.subjects.every((s) => typeof s === "string")) return "subjects";
  return undefined;
}

/** What is left of a record once its data had to go: who, when and which error name, and nothing captured. */
export function scrub(record: CapsuleRecord, keepSubjects = false): void {
  const old: BundleV1 = record.bundle;
  record.bundle = {
    version: 1,
    id: old.id,
    createdAt: old.createdAt,
    app: old.app,
    error: { name: old.error.name, message: "", stack: "", fingerprint: old.error.fingerprint },
    trigger: { method: old.trigger.method, path: "/", query: {}, headers: {}, body: null, at: old.trigger.at },
    trail: [],
    state: { tables: {}, flags: {}, config: {} },
    redaction: { policy: old.redaction.policy, kept: [], pseudonymised: [], dropped: [] },
    trace: { source: "none" },
    subjects: keepSubjects ? old.subjects : [],
    signature: "",
  };
  record.status = "expired";
  record.timeline = record.timeline.map(({ detail: _detail, ...step }) => step);
}
