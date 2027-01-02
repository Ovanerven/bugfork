# Integrations

## SDK

The SDK is TypeScript source in this npm workspace (`@bugfork/sdk`). It is not on npm. Use Node 22 or later with `tsx` or a TypeScript-aware bundler.

Make one shared instance. Use two separate keys: one to sign bundles, one to make pseudonyms. Keep both outside replay images.

```ts
// bugfork.ts
import { createBugfork } from "@bugfork/sdk";

export const bugfork = createBugfork({
  app: { name: "charts", commit: process.env.APP_COMMIT!, runtime: "node22" },
  endpoint: process.env.BUGFORK_ENDPOINT!, // full URL that ends in /api/ingest
  ingestSecret: process.env.BUGFORK_INGEST_SECRET!,
  hmacKey: process.env.BUGFORK_HMAC_KEY!,
  policy: { keep: ["query.timezone", "query.startAt", "query.endAt", "query.unit"] },
});
bugfork.environment(() => ({
  services: [{ name: "postgres", image: process.env.POSTGRES_IMAGE! }],
}));
```

Register scoped row providers with `bugfork.state()`. Your replay image must supply the health, seed and fingerprint hooks. See the [SDK guide](../packages/sdk/README.md), the [replay image contract](../packages/contract/src/index.ts) and the [Umami integration patch](../apps/umami-capsule/patches/bugfork-sdk.patch).

Get session and subject IDs from trusted authentication. Without a `sessionKey` resolver, each request is isolated and the bundle has no request trail.

### Start with Sentry

Keep Sentry. Add the Bugfork middleware and hand Sentry the `beforeSend` hook.

```ts
import { hono } from "@bugfork/sdk/hono"; // or { express } from "@bugfork/sdk/express"
import { beforeSend } from "@bugfork/sdk/sentry";

Sentry.init({ dsn: process.env.SENTRY_DSN, beforeSend: beforeSend(bugfork) });
const hooks = hono(bugfork, { sessionKey: c => c.get("userId"), subjectIds: c => [c.get("userId")] });
app.use("*", hooks.middleware); // Express: app.use(express.json(), hooks.middleware)
```

A Sentry event from a request gets `tags.capsule_id`. What you can rely on:

- The request, the error and the earlier requests are fixed when the capture starts. With Sentry that is when `beforeSend` runs, shortly after the failure.
- Rows are read right after that. A write in between can show up in them.
- The customer's response does not wait for the capture, except on serverless (`VERCEL` or `AWS_LAMBDA_FUNCTION_NAME` set). The HTTP adapters take `waitUntil` to avoid that.
- Captures still running when the process dies are lost. Call `await bugfork.flush()` on shutdown.
- An error outside a request is reported to `onError` and nothing is sent.
- At most 4 captures run at once (`maxConcurrent`) and each fingerprint makes at most 5 bundles a minute (`maxPerMinute`). The service's repeat count is the number of bundles it got, not the number of customers.
- Each provider gets 2 seconds (`providerTimeoutMs`). One that fails contributes no rows.
- `environment.machine` (CPUs, memory, architecture) is filled automatically in Node from cgroup v2, then v1, then the host. What cannot be known is left out.

### Adapters

| Adapter | Import | Status |
| --- | --- | --- |
| Next.js | `@bugfork/sdk/next` | Used in the real Umami run on Virtax |
| Hono | `@bugfork/sdk/hono` | Used by the Ledgerly example, tests |
| Express | `@bugfork/sdk/express` | Runnable example, unit tests |
| Sentry | `@bugfork/sdk/sentry` | Tests on Hono and Express apps; one manual Express check with `@sentry/node` 11.30.0 |
| PostHog | `@bugfork/sdk/posthog` | Unit tests only |
| Cloudflare Workers | `@bugfork/sdk/cloudflare` | Unit tests only |
| AWS Lambda | `@bugfork/sdk/lambda` | Unit tests only |
| OpenTelemetry | `@bugfork/sdk/otel` | Unit tests only |

**Hono.** Install after authentication and before the routes. `onError` answers without waiting for the capture.

```ts
import { hono } from "@bugfork/sdk/hono";
const hooks = hono(bugfork, { sessionKey: c => c.get("userId"), subjectIds: c => [c.get("userId")] });
app.use("/api/*", hooks.middleware).onError(hooks.onError);
```

**Express.** Install after authentication and `express.json()`, before your final error handler. To run a synthetic example, use `npm run example -w @bugfork/sdk`.

```ts
import { express } from "@bugfork/sdk/express";
const hooks = express(bugfork, { sessionKey: req => req.user.id, subjectIds: req => [req.user.id] });
app.use(hooks.middleware, routes, hooks.errorMiddleware);
```

**Next.js.** Use `instrumentation.ts`. Load the adapter only in the Node.js runtime. Next.js gives request metadata, but not the request body.

```ts
import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async (error, request) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { next } = await import("@bugfork/sdk/next");
  const { bugfork } = await import("./bugfork");
  await next(bugfork)(error, request);
};
```

**PostHog, Cloudflare Workers, AWS Lambda, OpenTelemetry.**

```ts
import { wrapCaptureException } from "@bugfork/sdk/posthog";
const captureException = wrapCaptureException(bugfork, posthog);

import { withBugfork as worker } from "@bugfork/sdk/cloudflare";
export default { fetch: worker(bugfork, handleFetch) };

import { withBugfork as lambda } from "@bugfork/sdk/lambda";
export const handler = lambda(bugfork, handleInvocation, (event, ctx) => ({
  sessionKey: event.userId,
  trigger: requestFrom(event), // method, path, query, headers, body, at
}));

import { BugforkSpanProcessor } from "@bugfork/sdk/otel";
const provider = new NodeTracerProvider({ spanProcessors: [new BugforkSpanProcessor(bugfork)] });
```

Workers need `nodejs_compat`. Like Sentry, PostHog and OpenTelemetry use the request of an HTTP adapter, or a context factory given as the last argument. Lambda needs the factory. Sentry beside Next.js has no request to use, so capture with the Next.js adapter there.

## MCP server

The MCP server (`@bugfork/mcp`) runs on your machine over stdio. It sends each command to the service, and the service runs the command inside the fork. Build it with `npm run build`.

Set `BUGFORK_API` (the service base URL without `/api`) and `BUGFORK_TOKEN` in the shell that starts the client. Do not put credentials in prompts or config files.

**Claude Code.** Run this command from the repo root. Then start Claude Code in the same shell.

```sh
claude mcp add bugfork -- node "$PWD/packages/mcp/dist/cli.js"
```

**Codex.** Add this entry to `~/.codex/config.toml`. Use your absolute path.

```toml
[mcp_servers.bugfork]
command = "node"
args = ["/absolute/path/to/bugfork/packages/mcp/dist/cli.js"]
env_vars = ["BUGFORK_API", "BUGFORK_TOKEN"]
```

**Tools.** `capsule_list`, `capsule_show`, `capsule_fork`, `capsule_replay`, `capsule_exec`, `capsule_read`, `capsule_write`, `capsule_apply`, `capsule_verify`, `capsule_reset`, `capsule_diff`, `capsule_close`. Descriptions are in the [MCP README](../packages/mcp/README.md).

- `capsule_show` starts with what the bug needs: `summary`, `needs`, `matched` and the recorded environment.
- `capsule_verify` with `checkout`, the absolute path of your clone, checks your uncommitted changes in a clean fork in one call.
- `capsule_reset` keeps your edits by default. Send `keep_changes: false` for a clean fork.
- `capsule_verify` passes only when the trigger answers 2xx or 3xx without the original error.
- After it passes, leave the fork open and run `bugfork pr <id>`. It opens a pull request from exactly the diff that passed. Any edit after that needs a new `capsule_verify`. No MCP tool opens the pull request.
- `capsule_close` removes the fork and its verified diff.
- With `--fake`, the MCP server uses its own built-in Ledgerly example. It does not connect to the demo service.

Example prompt:

> Use only the capsule tools. Find the Umami bugfork, fork it and replay the failing chart request. Check the live database, fix the cause and test sibling cases. Run capsule_verify, show me the diff and leave the fork open.

## Webhook

Set `BUGFORK_WEBHOOK_URL` on the service to tell the team when a capsule is captured. A Slack incoming webhook URL works as it is. `BUGFORK_CONSOLE_URL` adds a link to the capsule. `BUGFORK_WEBHOOK_SECRET` signs each message, for your own receiver. The format is in the [service README](../packages/service/README.md#webhook).

## Pull request

When `capsule_verify` has passed and the fork is still open, run this in your clone of the app:

```sh
bugfork pr <capsule> --dry-run   # shows the files, title and body, pushes nothing
bugfork pr <capsule>
```

It uses your own `git` and `gh` logins and refuses a diff that changed after verify. A person reviews and merges. Options are in the [service README](../packages/service/README.md#pull-request).
