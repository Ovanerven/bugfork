// The SDK as each app uses it. Bundled to /opt/capsule/hook.mjs, so the app needs no extra dependency.
import { writeFileSync } from "node:fs";
import { createBugfork, fingerprint, type BugforkOptions } from "@bugfork/sdk";

export { express } from "@bugfork/sdk/express";
export { hono } from "@bugfork/sdk/hono";

const env = process.env;

/** In production mode a failure becomes a signed bundle in /captures, and is sent when BUGFORK_ENDPOINT is set. */
export function createHook(app: { name: string; runtime: string }, policy: BugforkOptions["policy"] = {}) {
  return createBugfork({
    app: { ...app, commit: env.CAPSULE_COMMIT! },
    appRoot: "/app",
    endpoint: env.BUGFORK_ENDPOINT || "", sample: env.BUGFORK_ENDPOINT && env.CAPSULE_MODE !== "replay" ? 1 : 0,
    ingestSecret: env.BUGFORK_INGEST_SECRET || "dev-secret",
    hmacKey: env.BUGFORK_HMAC_KEY || "demo-only",
    policy,
    onBundle: (bundle) => { if (env.CAPSULE_MODE !== "replay") writeFileSync(`/captures/${bundle.id}.json`, JSON.stringify(bundle, null, 2)); },
    onError: console.error,
  });
}

/** In replay mode: tells the supervisor which error this request ended in. Call it where the app handles errors. */
export function replayed(error: unknown, requestId: unknown) {
  if (env.CAPSULE_MODE !== "replay" || !/^[a-f0-9-]{36}$/.test(String(requestId))) return;
  writeFileSync(`/tmp/capsule-error.${requestId}`, fingerprint(error, "/app"), { mode: 0o600 });
}
