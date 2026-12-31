# Bugfork

<img src="assets/banner.png" alt="Three bug-shaped machines: a saved bug forks into two copies, one still failing and one fixed" width="100%">

When a request fails in production, Bugfork captures a small, redacted record of it and reproduces the same error in a Virtax microVM. Your coding agent then forks that VM, fixes the bug and replays the request to check the fix.

## How it works

1. **Capture the failure.** The SDK in your app sends a bundle: a signed, redacted JSON record of the failure. It contains the failing request, up to 20 earlier requests from that session, the database rows you select, the commit and the database image. Production is never snapshotted.
2. **Reproduce it.** Bugfork boots the replay image you built for your app in a Virtax microVM with no network egress. It loads the rows and replays the requests. Only if the same error appears does it save a point: the memory, processes and disks of the microVM right after the error.
3. **Fix it in a fork.** A fork is a new microVM that starts from the point. Your coding agent uses MCP tools to read code, run commands and query the live database in its fork. Verify restarts the app with the edited code and replays the requests. Reset gives the agent a new fork from the same point.

A capsule is the service record for one bundle: its timeline, its point and its forks.

## Example: Umami issue #4739

In [Umami #4739](https://github.com/umami-software/umami/issues/4739), Umami 3.4.1 on PostgreSQL 17 showed empty charts for the timezone `America/Buenos_Aires`. Postgres returned error 22023: time zone not recognized. The code path is the same on every machine. The cause is the Debian image under Postgres. The Debian 13 image does not know this legacy name. The Debian 12 image does.

We made one bundle from a synthetic production stack. Then we rebuilt it on each database image:

| Database image | Response | Result |
| --- | --- | --- |
| `postgres:17.12-trixie` (Debian 13, production) | 500 | Same fingerprint |
| `postgres:17.12-bookworm` (Debian 12, development) | 200 | Not reproduced |

Measured on Virtax 0.1.28 with nested KVM on a boxd VM, 30 Dec 2026. These are single runs. Fork, reset and verify used a 4 vCPU / 4 GiB capsule VM.

| Step | Time |
| --- | ---: |
| Bundle ingest to point, warm image cache | about 11 s |
| Fork from the point | 348 ms |
| Reset (new fork from the point) | 278 ms |
| Verify, including the Next.js rebuild | 36.8 s |
| Claude Code session, from prompt to verified fix and diff | 6.6 min |

Claude Code had only the capsule tools, in a fork with no egress. It found 113 timezone names that Umami accepts and this Postgres rejects. It also found a wrong mapping from `Asia/Jayapura` (UTC+9) to `Asia/Pontianak` (UTC+7). The [upstream fix](https://github.com/umami-software/umami/commit/cebd7319da) removes the same line. See the [agent run](infra/killtest/claude-code-live-run.jsonl), the [agent patch](infra/killtest/claude-code-fix.patch) and [all measurements and limits](docs/RESULTS.md).

The same Debian 13 change causes open issues in [Reactive Resume](https://github.com/reactive-resume/reactive-resume/issues/4184), [Silo](https://github.com/Silo-Server/silo-server/issues/7223), [AutoGPT](https://github.com/Significant-Gravitas/AutoGPT/issues/18010) and [docker-library/postgres](https://github.com/docker-library/postgres/issues/1355).

## Try the demo

You need Node.js 22.12 or later and npm. You do not need Docker, a VM or an API key.

```sh
npm install && npm run demo
```

Open the console at <http://127.0.0.1:4310>. The demo starts the service in fake mode and sends it a synthetic Umami bundle. Fake mode simulates the microVM and all timings. It does not run Umami or SQL. The terminal shows a `claude mcp add` command for this demo. Run it in a second terminal to connect Claude Code. Press Ctrl+C to stop the demo and delete its data. If a port is busy, use `BUGFORK_PORT=8788 PORT=4311 npm run demo`.

## Use a real Virtax cluster <a id="run-it-for-real-on-virtax"></a>

1. Set up a Linux host with KVM, Virtax and a registry. Follow [host setup](infra/bootstrap-host.md). Step 6 makes the `bugfork` command.
2. Build the replay image for the recorded commit. Use the same image for capture and replay. See the [Umami guide](apps/umami-capsule/DEMO.md).
3. On the host, trigger the production error and rebuild its bundle:

```sh
apps/umami-capsule/scripts/trigger.sh prod
bugfork reproduce "$(ls -t apps/umami-capsule/.local/prod/cap_*.json | head -1)"
```

4. On your laptop, forward the service port. Keep this command open:

```sh
ssh -N -L 8787:127.0.0.1:8787 bugfork-host.boxd
```

5. In a second terminal, set `BUGFORK_TOKEN` from your secret store. Then start the console:

```sh
export BUGFORK_API=http://127.0.0.1:8787
npm run build && npm start -w @bugfork/console
```

## Add the SDK to your app

The SDK is TypeScript source in this workspace (`@bugfork/sdk`). It is not on npm yet. This example uses Hono:

```ts
import { Hono } from "hono";
import { createBugfork } from "@bugfork/sdk";
import { hono } from "@bugfork/sdk/hono";

const app = new Hono<{ Variables: { userId: string } }>(); // your auth middleware sets userId
const bugfork = createBugfork({
  app: { name: "charts", commit: process.env.APP_COMMIT!, runtime: "node22" },
  endpoint: process.env.BUGFORK_ENDPOINT!, // ends in /api/ingest
  ingestSecret: process.env.BUGFORK_INGEST_SECRET!,
  hmacKey: process.env.BUGFORK_HMAC_KEY!,
  policy: { keep: ["query.timezone"] },
});
const hooks = hono(bugfork, { sessionKey: c => c.get("userId"), subjectIds: c => [c.get("userId")] });
app.use("/api/*", hooks.middleware).onError(hooks.onError);
```

Put the hooks after authentication. Use `bugfork.state()` to send the rows of the failing user. There are 8 adapters: Next.js, Hono, Express, Sentry, PostHog, Cloudflare Workers, AWS Lambda and OpenTelemetry. Only Next.js ran in the real Umami run. See [integrations](docs/INTEGRATIONS.md).

## Connect Claude Code

Set `BUGFORK_API` and `BUGFORK_TOKEN` in your shell. Then run these commands from the repo root:

```sh
npm run build
claude mcp add bugfork -- node "$PWD/packages/mcp/dist/cli.js"
```

The MCP server has 12 tools. Codex setup and the tool list are in [integrations](docs/INTEGRATIONS.md#mcp-server).

## What we built during the hackathon

We wrote all Bugfork code in this repo during the hackathon, on 30 and 31 Dec 2026:

- The SDK: capture, redaction, signing and 8 adapters.
- The service and CLI: bundle ingest, Virtax rebuild, point, fork, reset, verify, TTL sweep and purge.
- The MCP server with 12 tools, and a read-only web console.
- Two demo apps: the Umami bug and a synthetic billing app (Ledgerly).
- The measured runs in [docs/RESULTS.md](docs/RESULTS.md).

Umami, its upstream fix and Virtax are third-party work.

## Safety

- Only a signed, redacted bundle leaves your app. The SDK drops free text and headers by default. It always drops recognized card data and secrets.
- Replay and forks have no network egress. Model API keys stay outside the microVM.
- Capsules expire after 7 days. `bugfork purge --subject <hashedId>` deletes the data of one person.
- The audit log records each open, fork, command, write, reset and purge.

Read [docs/SAFETY.md](docs/SAFETY.md) before you send real data. It is not legal advice.

## License

[Apache-2.0](LICENSE)
