# Repro Capsule

**Turn a production 500 into a running machine your coding agent can reset in about 0.3 seconds.**

[Umami #4739](https://github.com/umami-software/umami/issues/4739) left a user staring at empty charts. The same request worked on the developer’s machine. Both ran Postgres 17.12. The difference was the Debian image underneath it.

```text
Production error → SDK redacts and signs the request, scoped state, commit and runtime details
Virtax service   → boot offline → seed → replay → match the error fingerprint → capture a point
Human or agent   → fork that point → inspect → edit → check fix → save the diff or reset
```

A **point** preserves the rebuilt machine’s running processes, memory and disks together. Each investigator gets an independent fork. Production keeps running and is never snapshotted.

## Try it in 2 minutes (no VM)

Use Node.js 22.12+ and npm in the repo root. No Docker, account or API key required.

```sh
npm install && npm run demo
```

Open [the console](http://127.0.0.1:4310). Look for **Fingerprint matched** and HTTP 500 on the Timeline. Open **Redaction** to see why the timezone survived and the authorization header didn’t. **Bundle** shows the recorded Postgres image and the three seed rows.

The launcher signs a fresh copy of the [synthetic Umami fixture](packages/service/fixtures/umami-bundle.json), submits it to the service on loopback port 8787 and connects the console to that same service. **Fake mode simulates the VM and all timings.** It returns the recorded failure without running Umami, SQL or edited code. The optional MCP commands printed in the terminal share this session. Ctrl+C stops it and discards its temporary data. For other ports, run `CAPSULE_PORT=8788 PORT=4311 npm run demo`.

## What happened on real Virtax

[Recorded measurements](infra/killtest/RESULTS.md) · 30 Dec 2026 · Virtax 0.1.28 · nested KVM on a boxd VM. These are individual runs. The video [shot list](docs/VIDEO.md) links the evidence to each scene.

### One bundle, two outcomes

Umami 3.4.1 accepted `America/Buenos_Aires`. The production database only knew the canonical spelling `America/Argentina/Buenos_Aires`.

| Rebuild | Database image | Pageviews response | Original error |
| --- | --- | --- | --- |
| Production · Debian 13 | `postgres:17.12-trixie` | **500** | Same fingerprint |
| Development · Debian 12 | `postgres:17.12-bookworm` | **200** | Did not reproduce |

### Not a one-off

The same environment-only failure (Postgres images moving to Debian 13 put legacy timezone links behind the `tzdata-legacy` package) is open in other projects right now:

| Project | Issue | Last activity |
| --- | --- | --- |
| Reactive Resume | [#4184](https://github.com/reactive-resume/reactive-resume/issues/4184) Legacy timezones break AI usage query | 30 Dec 2026 |
| Silo | [#7223](https://github.com/Silo-Server/silo-server/issues/7223) Admin Insights 500 when the browser timezone is `Asia/Calcutta` | 28 Dec 2026 |
| AutoGPT | [#18010](https://github.com/Significant-Gravitas/AutoGPT/issues/18010) Saving a legacy timezone name returns 500 | 11 Dec 2026 |
| docker-library/postgres | [#1355](https://github.com/docker-library/postgres/issues/1355) Obsolete time zones not recognized anymore | 28 Oct 2026 |

Each one works on a developer machine with an older image, and fails in production with the new one. A capsule records the production image, so the rebuild fails the same way.

### From signed bundle to point

| Step | First run (ms) | Warm cache (ms) | Evidence |
| --- | ---: | ---: | --- |
| Ingest | 1 | 1 | HMAC verified |
| Import image | 74,887 | 44 | 3.7 GB replay image |
| Boot microVM | 2,319 | 2,855 | Egress off |
| Seed | 7,045 | 3,307 | Three rows in three tables |
| Replay | 1,985 | 2,944 | HTTP 500 |
| Match fingerprint | 0 | 0 | `c14432716c367d479d0972fc79c23348d9eac8b8` |
| Capture point | 2,001 | 2,122 | Ready to fork |

Budget about **72 seconds** for a cold image import after a worker restart. Cached imports took **38–44 ms**. A warm run reached the point in **about 11 seconds**. The reset time below starts from an existing point.

### Claude Code in an offline fork

| Live MCP run | Result |
| --- | --- |
| Effort | 25 turns, 24 tool calls, 6.6 minutes, $1.06 in API costs |
| Investigation | Replayed the 500 and queried the fork’s live Postgres. Found 113 rejected names, 18 in Umami’s picker. |
| Additional bug | `Asia/Jayapura` (UTC+9) mapped to `Asia/Pontianak` (UTC+7). The [upstream fix](apps/umami-capsule/patches/upstream-fix.patch) also removes that mapping. |
| After the edit | Separate timezone test accepted 597 names with 0 rejections. `capsule_verify` passed with HTTP 200 in 36.8 s. |

[Full agent run](infra/killtest/claude-code-live-run.jsonl) · [Agent patch](infra/killtest/claude-code-fix.patch) · [Upstream commit](https://github.com/umami-software/umami/commit/cebd7319da)

### How machine size affected the loop

| Capsule VM | boxd host | Verify including Next rebuild | Fork | Reset |
| --- | --- | ---: | ---: | ---: |
| 2 vCPU / 2 GiB | 2 vCPU / 8 GiB | 80.5 s | 748 ms | 384 ms |
| 2 vCPU / 2 GiB | 4 vCPU / 16 GiB | 82.5 s | 739 ms | 241 ms |
| 4 vCPU / 4 GiB | 4 vCPU / 16 GiB | 50.1 s, then 36.8 s in the agent run | 348 ms | 278 ms |

**What a pass means.** Replay sends the trigger to the running process. Verify restarts with the edited code, seeds again and replays the trail plus trigger. Only the trigger determines the verdict. Any response below 500 without the original fingerprint passes, including a 4xx. A one-alias patch passed while other names still failed. Check response content and run broader tests before shipping.

## Run it for real on Virtax

1. Follow [host setup](infra/bootstrap-host.md) for a Linux host with KVM, Virtax and a registry. Choose the Umami instructions in steps 5 and 6. The [Umami guide](apps/umami-capsule/DEMO.md) covers the synthetic app in more detail. The host and model provider can incur charges.
2. Build the replay image for the recorded commit with the matching database image. Use that same build for capture. The service imports a prebuilt image from `CAPSULE_APP_IMAGE` and appends the commit as its tag if untagged. It does not infer a Dockerfile from the bundle. Set `CAPSULE_PREWARM_COMMITS` with an untagged repository to warm the cache.
3. Use the [signed-file walkthrough](infra/bootstrap-host.md#7-connect-privately-laptop) to seed the synthetic stacks, trigger the production 500 and run `capsule reproduce <bundle.json>`. Compare with `apps/umami-capsule/scripts/trigger.sh dev`. If the SDK posts directly to the service, skip manual ingestion.
4. Use `capsule list` and `capsule open <id> --rm` on the host for your own shell. For the laptop console, forward the private service with `ssh -N -L 8787:127.0.0.1:8787 capsule-host.boxd`. In another shell set `CAPSULE_API=http://127.0.0.1:8787`, export it and supply `CAPSULE_TOKEN` through your environment. Run `npm run build && npm start -w @capsule/console`.

[Service API and CLI](packages/service/README.md) · [Replay image contract](packages/contract/src/index.ts) · [Host reboot helper](infra/after-boot.sh) for the manual `~/capsule` setup only.

## Connect Claude Code or Codex

For the local Umami demo, copy **one** of the commands printed by `npm run demo`. Ask the agent to list capsules, show Umami, fork, replay, reset cleanly and close. Watch **Forks & audit**. Passing `--fake` to the MCP process itself opens its separate Ledgerly example.

For a real service, build with `npm run build` and export `CAPSULE_API` (base URL without `/api`) and `CAPSULE_TOKEN` in the shell that launches your client. Keep credentials out of prompts and config files.

**Claude Code** — run from this checkout, then start Claude Code in that shell.

```sh
claude mcp add capsule -- node "$PWD/packages/mcp/dist/cli.js"
```

**Codex** — add this entry to `~/.codex/config.toml`, replacing the absolute path. Start Codex from the same environment.

```toml
[mcp_servers.capsule]
command = "node"
args = ["/absolute/path/to/repro-capsule/packages/mcp/dist/cli.js"]
env_vars = ["CAPSULE_API", "CAPSULE_TOKEN"]
```

> Use only the capsule tools. Find the Umami capsule, fork it and replay the failing chart request. Check the live database, fix the cause and test sibling cases. Run capsule_verify, show me the diff and close the fork.

Save `capsule_diff` before closing. `capsule_reset` carries edits forward by default. Pass `keep_changes: false` for a clean fork. [All 12 tools](packages/mcp/README.md)

## Drop capture into your app

The SDK ships as TypeScript source in this npm workspace. Use `tsx` or a TypeScript-aware bundler. Configure a shared instance in `capsule.ts`. Supply the deployed commit, the full ingest URL ending in `/api/ingest`, two separate keys and the public database image reference.

```ts
import { createCapsule } from "@capsule/sdk";

export const capsule = createCapsule({
  app: { name: "charts", commit: process.env.APP_COMMIT!, runtime: "node22" },
  endpoint: process.env.CAPSULE_ENDPOINT!,
  ingestSecret: process.env.CAPSULE_INGEST_SECRET!,
  hmacKey: process.env.CAPSULE_HMAC_KEY!,
  policy: { keep: ["query.timezone", "query.startAt", "query.endAt", "query.unit"] },
});
capsule.environment(() => ({
  services: [{ name: "postgres", image: process.env.POSTGRES_IMAGE! }],
}));
```

Register scoped row providers with `capsule.state()` and implement replay-only health, seed and fingerprint hooks in your image. See the [provider guide](packages/sdk/README.md) and [actual Umami integration](apps/umami-capsule/patches/capsule-sdk.patch). The snippets below assume your configured `capsule` and existing framework objects. Derive session and subject IDs from trusted authentication. Without a session resolver, requests are isolated.

**Express** — after authentication and JSON parsing, before your final error handler.

```ts
import { express } from "@capsule/sdk/express";
const hooks = express(capsule, { sessionKey: req => req.user.id, subjectIds: req => [req.user.id] });
app.use(hooks.middleware, routes, hooks.errorMiddleware);
```

**Hono** — install after authentication and before the routes.

```ts
import { hono } from "@capsule/sdk/hono";
const hooks = hono(capsule, { sessionKey: c => c.get("userId"), subjectIds: c => [c.get("userId")] });
app.use("/api/*", hooks.middleware).onError(hooks.onError);
```

**Next.js** — in `instrumentation.ts`, load the Node-only adapter after checking the runtime. Next supplies request metadata without the consumed body.

```ts
import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async (error, request) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { next } = await import("@capsule/sdk/next");
  const { capsule } = await import("./capsule");
  await next(capsule)(error, request);
};
```

<details>
<summary>Sentry, PostHog, Cloudflare Workers, Lambda and OpenTelemetry</summary>

**Sentry**

```ts
import { beforeSend } from "@capsule/sdk/sentry";
Sentry.init({ beforeSend: beforeSend(capsule) });
```

**PostHog**

```ts
import { wrapCaptureException } from "@capsule/sdk/posthog";
const captureException = wrapCaptureException(capsule, posthog);
captureException(error);
```

**Cloudflare Workers** — enable `nodejs_compat` and use Worker bindings for configuration.

```ts
import { withCapsule } from "@capsule/sdk/cloudflare";
export default { fetch: withCapsule(capsule, handleFetch) };
```

**AWS Lambda**

```ts
import { withCapsule } from "@capsule/sdk/lambda";
export const handler = withCapsule(capsule, handleInvocation);
```

**OpenTelemetry**

```ts
import { CapsuleSpanProcessor } from "@capsule/sdk/otel";
const provider = new NodeTracerProvider({ spanProcessors: [new CapsuleSpanProcessor(capsule)] });
```

Sentry, PostHog, Lambda and OTel default to a synthetic exception trigger. Pass a context factory as the last argument to supply the actual HTTP request for replay.

</details>

Only Express, Hono and Next.js have been exercised end to end. The other five adapters have unit coverage.

## Safety and privacy

*Engineering notes only. This is not legal advice or a compliance certification.*

- **No production snapshot.** Only a signed, redacted bundle leaves the app. The point is taken inside the rebuilt VM after the fingerprint matches. The demo uses synthetic data throughout.
- **GDPR minimisation.** Query only rows linked to the failing user. Unknown free text and request headers are denied by default. IDs, numeric values and dates can survive. Pseudonyms still need access controls. Review allowlists, paths, metadata and the redaction report before enabling delivery.
- **PCI and secrets.** The SDK drops PAN, CVV, IBAN, authorization, cookies and recognized secret fields before signing. Card stubs use test digits. Never copy production secrets into providers, image layers, URLs, logs or commands. Pattern matching cannot detect every sensitive value.
- **Retention and erasure.** The default TTL is seven days. The sweeper scrubs captured data and removes points and forks. Register `subjectIds` and use `capsule purge --subject <hashedId>` with the SDK’s `hashSubject(id, hmacKey)` result. Check cleanup failures and retry them. Audit history and minimal expired-record metadata remain.
- **Isolation and audit.** Egress is off for replay and forks. Model keys stay on the client, outside the VM. The guest gets a fresh seed token. The audit log records actor, time, capsule and operations such as opens, forks, commands, writes, resets and purges. Protect that log and treat agent tool output as untrusted.

## What's new during the hackathon

All Repro Capsule work in this repository was built during the hackathon, **30–31 Dec 2026**. That includes capture and redaction, the replay contract, Virtax orchestration, MCP tools, CLI, console, synthetic demos and measured runs. Umami and its upstream fix are third-party references.

## Repo map

| Path | Start here for |
| --- | --- |
| [SDK](packages/sdk/) · [Contract](packages/contract/src/index.ts) | Capture, adapters, signing and Bundle v1 |
| [Service](packages/service/) · [MCP](packages/mcp/) | Virtax lifecycle, HTTP API, CLI and agent tools |
| [Console](apps/console/) | Read-only timeline, bundle, redaction and audit views |
| [Umami](apps/umami-capsule/DEMO.md) · [Ledgerly](apps/ledgerly/) | Real upstream bug and synthetic billing example |
| [Infra](infra/bootstrap-host.md) · [Evidence](infra/killtest/RESULTS.md) · [Video](docs/VIDEO.md) | Host setup, measured results and recording guide |

Run `npm run build` and `npm test` from the root to check all workspaces.

[Apache-2.0](LICENSE) · Copyright 2026 the Repro Capsule authors.
