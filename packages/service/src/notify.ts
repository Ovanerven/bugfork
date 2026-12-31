// The webhook that tells the team a capsule was captured. Its address comes from the operator's environment only,
// and the message holds a few named values of the record: nothing else of the bundle leaves.
import { createHmac } from "node:crypto";
import type { CapsuleRecord } from "@bugfork/contract";

export interface Webhook {
  url: string;
  secret?: string;
  consoleUrl?: string;
}

export function webhookFrom(env: NodeJS.ProcessEnv): Webhook | undefined {
  const raw = env.BUGFORK_WEBHOOK_URL;
  if (!raw) return undefined;
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  // The value is not repeated: a Slack webhook URL is a secret.
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new Error("BUGFORK_WEBHOOK_URL must be an http or https URL without credentials");
  }
  return {
    url: url.href,
    ...(env.BUGFORK_WEBHOOK_SECRET ? { secret: env.BUGFORK_WEBHOOK_SECRET } : {}),
    ...(env.BUGFORK_CONSOLE_URL ? { consoleUrl: env.BUGFORK_CONSOLE_URL.replace(/\/+$/, "") } : {}),
  };
}

const oneLine = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").slice(0, 200);
/** Slack reads <...> as mentions and links. */
const slack = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function needs(record: CapsuleRecord): string {
  const { verdict, controls } = record.needs ?? {};
  if (verdict === "history") return " It needs the earlier requests.";
  if (verdict !== "environment") return "";
  const dev = controls?.find((c) => c.name === "dev-environment");
  return dev && !dev.reproduced && dev.status >= 200 && dev.status < 400
    ? " It fails in production's environment and works in yours."
    : " It fails in production's environment.";
}

export function message(hook: Webhook, record: CapsuleRecord) {
  const app = oneLine(record.bundle.app.name);
  const error = oneLine(record.bundle.error.name);
  const count = record.occurrences?.count;
  const url = hook.consoleUrl ? `${hook.consoleUrl}/#${encodeURIComponent(record.id)}` : undefined;
  const seen = count && count > 1 ? ` Seen ${count} times.` : "";
  return {
    text: slack(`${app}: ${error} is ready to fork.${needs(record)}${seen}${url ? ` ${url}` : ""}`),
    metadata: {
      event_type: "capsule_captured",
      event_payload: {
        id: record.id,
        app,
        error,
        ...(record.needs ? { verdict: record.needs.verdict } : {}),
        ...(count ? { occurrences: count } : {}),
        ...(url ? { url } : {}),
      },
    },
  };
}

export const signature = (secret: string, timestamp: string, body: string) =>
  `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

/** Never throws: a webhook that fails must not change anything about the capsule. */
export async function notify(hook: Webhook, record: CapsuleRecord, options: { waitsMs?: number[]; timeoutMs?: number } = {}): Promise<void> {
  const { waitsMs = [1_000, 4_000], timeoutMs = 5_000 } = options;
  let failure = "";
  try {
    const body = JSON.stringify(message(hook, record));
    for (let attempt = 0; attempt <= waitsMs.length; attempt++) {
      if (attempt) await new Promise((later) => setTimeout(later, waitsMs[attempt - 1]));
      const timestamp = String(Math.floor(Date.now() / 1000));
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (hook.secret) {
        headers["x-bugfork-timestamp"] = timestamp;
        headers["x-bugfork-signature"] = signature(hook.secret, timestamp, body);
      }
      try {
        const response = await fetch(hook.url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
        await response.body?.cancel();
        if (response.ok) return;
        failure = `HTTP ${response.status}`;
        if (response.status !== 429 && response.status < 500) break;
      } catch (error) {
        // Only the kind of error: its message could name the URL.
        failure = error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network error";
      }
    }
  } catch {
    failure = "could not build the message";
  }
  console.error(`capsule ${record.id}: webhook not delivered (${failure})`);
}
