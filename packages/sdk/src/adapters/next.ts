import { writeFile } from "node:fs/promises";
import { fingerprint } from "../crypto.ts";
import type { Bugfork } from "../types.ts";
import { httpRecord, identity, settle, type HttpOptions } from "./http.ts";

// Next exposes request metadata, not the consumed body, to instrumentation.onRequestError.
interface NextRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
}

/** Node runtime only. Dynamically import from instrumentation.ts after checking NEXT_RUNTIME. */
export function next(bugfork: Bugfork, options: HttpOptions<NextRequest> & { appRoot?: string } = {}) {
  return async function onRequestError(error: unknown, request: NextRequest) {
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(name, String(value));
      }
      if (process.env.CAPSULE_MODE === "replay") {
        // A proxy can correlate concurrent requests without trusting a previous 500's file.
        const id = headers.get("x-capsule-request-id");
        const suffix = id && /^[a-f0-9-]{36}$/.test(id) ? "." + id : "";
        const file = process.env.CAPSULE_ERROR_FILE || "/tmp/capsule-last-error";
        await writeFile(file + suffix, fingerprint(error, options.appRoot), { mode: 0o600 });
        return;
      }
      const trigger = httpRecord(request.method, request.path, headers, null);
      const capture = bugfork.start(error, { ...identity(request, options), trigger });
      await settle(capture, options.waitUntil);
    } catch { /* Reporting must never mask the original Next error. */ }
  };
}
