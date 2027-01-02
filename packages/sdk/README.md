# @bugfork/sdk

Capture a signed Bundle v1 when a request fails. The SDK keeps a short, redacted request history in memory, calls your scoped providers and sends JSON to the Bugfork service. The workspace exports TypeScript ESM. Use Node 22+ with `tsx` or a TypeScript-aware bundler.

## Configure once

Install the npm workspaces with `npm install` from the monorepo root. Use your existing Hono or Express app. The examples below share this instance.

```ts
import { createBugfork } from "@bugfork/sdk";

const bugfork = createBugfork({
  app: { name: "ledgerly", commit: process.env.APP_COMMIT!, runtime: "node22" },
  appRoot: process.cwd(),
  endpoint: "https://bugfork.example.com/api/ingest",
  ingestSecret: process.env.BUGFORK_INGEST_SECRET!,
  hmacKey: process.env.BUGFORK_HMAC_KEY!,
  policy: {
    keep: ["tenants.currency", "plans.unit_price", "body.plan", "headers.content-type"],
    forbiddenTables: ["health"],
  },
  onError: error => console.error("Bugfork capture failed", error),
});
```

Use separate, stable keys for ingestion and pseudonymisation. Keep both outside replay images. For local capture, set `sample: 0` and provide an `onBundle` callback.

## Start with Sentry

Keep Sentry. Add the Bugfork middleware and hand Sentry the `beforeSend` hook.

```ts
import { hono } from "@bugfork/sdk/hono"; // or { express } from "@bugfork/sdk/express"
import { beforeSend } from "@bugfork/sdk/sentry";

Sentry.init({ dsn, beforeSend: beforeSend(bugfork) });
const hooks = hono(bugfork, { sessionKey: c => c.get("tenantId"), subjectIds: c => [c.get("tenantId")] });
app.use("*", hooks.middleware); // Express: app.use(express.json(), hooks.middleware)
```

When Sentry reports an error from a request, the SDK captures that request and adds `tags.capsule_id` to the event. `beforeSend` returns without waiting for the capture, except on serverless. It only runs for events Sentry keeps after its own sample rate. An error outside a request is not captured: `onError` says so and nothing is sent.

## What a bundle holds

- The request, the error and the earlier requests are fixed when the capture starts, before your code runs on. With Sentry that is when `beforeSend` runs, shortly after the failure.
- Rows, flags, config and environment are read right after that. A write in between can show up in them.
- Capture runs in the background. Captures still running when the process dies are lost. Call `await bugfork.flush()` on shutdown.
- `environment.machine` (CPUs, memory, architecture) is filled automatically in Node from cgroup v2, then v1, then the host. What cannot be known is left out.

## Hono in three lines

Install after authentication. In this example authentication sets `tenantId` on the context.

```ts
import { hono } from "@bugfork/sdk/hono";
const hooks = hono(bugfork, { sessionKey: c => c.get("tenantId"), subjectIds: c => [c.get("tenantId")] });
app.use("/api/*", hooks.middleware).onError(hooks.onError);
```

The default error response is HTTP 500 with `{ error, capsuleId }`, sent without waiting for the capture. Supply `onError(error, c, capture)` in the options to return a custom response. `capture?.id` is the capsule id. `capsuleId` is left out when nothing was captured. If the app already distinguishes expected errors, call `hooks.onError(error, c)` only for unexpected failures. The adapter reads a clone of JSON bodies up to 64 KiB.

## Express in three lines

Install the recorder after authentication and `express.json()`. Mount your routes between the two middleware functions, then install your final error handler.

```ts
import { express } from "@bugfork/sdk/express";
const hooks = express(bugfork, { sessionKey: req => req.user.tenantId, subjectIds: req => [req.user.id] });
app.use(hooks.middleware, routes, hooks.errorMiddleware);
```

The error middleware sets `res.locals.capsuleId` and forwards the original error without waiting for the capture. The example assumes your authentication middleware defines `req.user`. For a standalone synthetic example run `npm run example -w @bugfork/sdk`, then request `GET /api/invoice/preview` on localhost port 3000. It prints a signed bundle locally by default. See [express-basic.ts](./examples/express-basic.ts).

## Scope state to the failing session

```ts
bugfork.state("tenant", async ({ sessionKey }) => ({
  tenants: await db.tenants.findMany({ where: { id: sessionKey } }),
  subscriptions: await db.subscriptions.findMany({ where: { tenant_id: sessionKey } }),
}));
bugfork.flags(({ sessionKey }) => flagsForTenant(sessionKey));
bugfork.config(() => ({ pricesInMajorUnits: true }));
```

Each named provider returns a map of table names to row arrays. Re-registering a name replaces that provider. Providers receive the original capture context inside your process. They run in parallel after the response may already be gone, so read any in-memory value they depend on before the first `await`. Tables are combined in registration order. Query only the relevant rows, exclude forbidden tables at the source, and return the state **before** the recorded requests if replay will apply those changes again. The SDK cannot infer tenant ownership from arbitrary rows. Use a verified session key. Without a resolver the HTTP adapters isolate each request, so there is no cross-request history.

## Serverless

On Vercel and AWS Lambda the runtime freezes after the response. When `VERCEL` or `AWS_LAMBDA_FUNCTION_NAME` is set, the Hono, Express, Next.js and Sentry adapters wait for the capture. The HTTP adapters take a `waitUntil` option to avoid that wait, for example `waitUntil` from `@vercel/functions`. Hono on Workers uses `c.executionCtx.waitUntil` by itself. PostHog cannot wait without changing its return value: call `await bugfork.flush()` or use an HTTP adapter.

## Other adapters

PostHog and OpenTelemetry use the request of the Hono, Express, Cloudflare or Lambda adapter, like Sentry. All three take an optional context factory as their last argument to supply the request yourself. One request and one error make one bundle, however many adapters see it.

```ts
import { wrapCaptureException } from "@bugfork/sdk/posthog";
const captureException = wrapCaptureException(bugfork, posthog);
captureException(error); // Forwards the original call and captures in the background

import { withBugfork as worker } from "@bugfork/sdk/cloudflare";
export default { fetch: worker(bugfork, handleFetch, { sessionKey: trustedSession }) };

import { withBugfork as lambda } from "@bugfork/sdk/lambda";
export const handler = lambda(bugfork, handleInvocation, (event, ctx) => ({
  sessionKey: event.userId,
  trigger: requestFrom(event), // a RequestRecord
}));

import { BugforkSpanProcessor } from "@bugfork/sdk/otel";
const provider = new NodeTracerProvider({ spanProcessors: [new BugforkSpanProcessor(bugfork)] });
```

Workers need `nodejs_compat` for Node built-ins and use `ctx.waitUntil` for capture. The Lambda adapter needs the context factory because it cannot guess the request behind an event. It waits for captures and rethrows the invocation error. The span processor uses the first exception event of each span. Its `forceFlush()` and `shutdown()` wait for running captures.

Next.js has no middleware hook here, so Sentry beside Next.js has no request to use. Capture with `@bugfork/sdk/next` there.

## Core contract

- `recordRequest(sessionKey, request)` stores a detached, redacted `RequestRecord` including response status. Record completed requests only. A request that fails is not part of its own trail.
- `withRequest({ context }, run)` makes a request current for everything `run` starts. `context()` is called when a capture starts and returns `{ sessionKey, trigger, subjectIds?, trace? }`. The trigger has `method`, `path`, a string map `headers`, a map `query` with a string or a list of strings per name, JSON `body` or null, and an ISO `at` timestamp, or a promise for that.
- `start(error, input?, trace?)` returns `{ id, done }` at once and never throws. Without `input` it uses the current request. `done` resolves to the signed `BundleV1`, or `undefined` when nothing could be captured. `capture(error, input?)` is `done`. It is `undefined` when `start` returned nothing.
- `maxConcurrent` (default 4) limits captures running at once in one process. Further failures go to `onError` and are not captured.
- `maxPerMinute` (default 5) limits bundles per fingerprint. Further failures get the id of the latest one, which may come from another session, and no new bundle. The service counts the bundles it receives, so its repeat count is not the number of failures or customers.
- `providerTimeoutMs` (default 2000) limits each provider and the wait for the request body. A provider that times out or throws is reported to `onError` and contributes nothing.
- `maxTrail` defaults to 20 and is capped at 20. `maxSessions` defaults to 256, with least recently used sessions evicted first. An entry over 16 KiB after redaction is skipped and reported. The in-memory trail is local to one process.
- `sample` is the fraction of bundles to POST, default 1. `timeoutMs` defaults to 3000 for the POST. Provider, delivery and hook errors go to `onError`. Unreadable capture input is reported and nothing is sent. A returned ID alone does not confirm ingestion.
- `onBundle(bundle)` receives a copy after the delivery attempt, even if sampling skipped the POST. It gets `providerTimeoutMs` too.
- `fingerprint(error, appRoot)` uses SHA-1 hex of `name|relative/file.ts:functionName`, skipping dependencies and Node internals. Use the same logical app root on capture and replay.
- `sign(bundle, ingestSecret)` returns a base64 HMAC-SHA256 over recursively sorted JSON excluding the top-level signature. The POST includes the signature in the body and `x-capsule-signature`. Check the header against the body and call `verify(bundle, ingestSecret)`.
- `hashSubject(id, hmacKey)` returns the HMAC-SHA256 hex string used in `subjects`. Use the same key and ID encoding for erasure lookups.

## default-v1

Unknown strings are dropped. Numbers, booleans, nulls, IDs and ISO dates survive. Use `policy.remapIds` to replace IDs consistently across matching fields. Direct identifiers become deterministic fakes. Secret and payment filters take precedence over `keep`. Cards become brand and test last-four stubs. Entries in `policy.forbiddenTables` are excluded case-insensitively.

Use exact leaf paths such as `tenants.currency`, `body.plan`, `query.sort`, `headers.x-tenant-id`, `flags.variant` and `config.region`. Header names are lowercase and require explicit opt-in. A structured query name counts only when it is written to the letter, such as `query.where[roles][contains]`. A name that is there more than once keeps all its values in order, or none when one of them has to go. The report uses full paths such as `state.tables.tenants[].currency`. Error messages default to `[redacted]`. Allow `error.message` only for controlled messages.

Treat field names, route paths, stack frame names and app metadata as public structure. Avoid putting secrets or personal data in them. Review providers and allowlists against synthetic examples before enabling delivery. Pattern matching cannot identify every sensitive value. Pseudonymised bundles still require access controls and a retention policy.

Run `npm run build -w @bugfork/sdk` for the type check and `npm test -w @bugfork/sdk` for the offline tests.
