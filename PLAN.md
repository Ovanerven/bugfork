# Bugfork: plan

Name: **Bugfork** (CLI `bugfork`), called Repro Capsule until 31 Dec 2026. A capsule is one saved failure.

**One line:** When production throws, a drop-in hook saves a small, redacted copy of the state that caused it. Virtax uses that copy to rebuild the app at the same commit, replays the user's steps until the same error happens again, and freezes that moment as a **point**. A developer or a coding agent then gets their own copy of the bug in about 0.1 s. They can reset to the exact failing moment as many times as they want, with no internet access and no secrets.

**Why it needs Virtax and not Docker:** the bug often lives in *process memory* as well as the DB, for example a warm cache or a sequence of earlier requests. A Docker image can rebuild the DB but not the running process. A Virtax point keeps memory, CPU, disks and devices together. So "reset to the moment of failure" is a 0.09 s start from a point, not a 30 s rebuild and replay. That reset is what makes agents useful here, because they try, fail, and try again.

Hackathon deadline: **2 Jan 2027 23:59 CET**. Our own target is to submit by **2 Jan 18:00**.

---

## 1. What we show (video ≤ 180 s)

| t | Scene | What is on screen |
|---|---|---|
| 0–15 | Hook | "Your coding agent can't fix a bug it can't see." A support ticket reads: "Invoice preview crashes for Kobe Coffee, works for everyone else, can't reproduce locally." |
| 15–40 | Prod error | **Ledgerly** (demo SaaS billing app) runs as "production". A customer changes plan and opens the invoice preview, which returns a 500. The Bugfork hook fires and a toast shows `capsule cap_7f3… created`. |
| 40–60 | Safe by design | The Bugfork viewer shows what was kept, hashed or dropped: emails become fake, card fields are removed, secrets are never copied. "No production memory or secrets ever leave prod." |
| 60–95 | Rebuild + reproduce | Console timeline: build image @ commit `a1b2c3` → boot microVM → seed redacted state → replay 3 requests → **same error fingerprint ✓** → point captured. Real timings come from Virtax. |
| 95–145 | Agent fixes it | Claude Code (or Codex) uses the Capsule **MCP server** in a fork with egress OFF: `capsule_replay` fails → `capsule_exec` inspects the live stale cache at the exact moment → edits → `capsule_verify` (restart + re-seed + full replay) passes → `capsule_diff`. A first wrong attempt is undone with `capsule_reset` (0.09 s, back to the exact bad moment). We also show `curl example.com` failing from inside the fork. |
| 145–165 | Human view | The developer runs `bugfork open cap_7f3…` and gets their own fork with a shell at the bug. The original point is untouched. |
| 165–180 | Drop-in | The 3-line install for Express, plus the adapter list: Sentry `beforeSend`, PostHog, Cloudflare Workers, AWS Lambda, OpenTelemetry. Close on "Every bug report becomes a runnable machine." |

**Real use case (beyond the video):** the SDK and adapters are real packages, and the README walks through adding them to your own Node app. Stretch goal: wire one real open-source Node app as a second example.

---

## 2. The demo bug (must be state-dependent and memory-dependent)

> **Update (user idea):** we prefer a **real bug from a real open-source app**. We run the commit before the fix, reproduce the bug in a capsule, let the agent fix it, and compare with the real upstream fix. Research is in `research/real_bugs.md`. Ledgerly (below) stays as the **fallback** and as the SDK's test app.
>
> **Chosen: Umami #4739** (https://github.com/umami-software/umami/issues/4739, 2026-11-05).
> - **Symptom:** a user with the timezone `America/Buenos_Aires` gets empty charts and Postgres error 22023.
> - **Fix:** upstream commit `cebd7319da`, released in v3.5.0. v3.4.1 has the bug.
> - **Verified by us:** `postgres:17` (Debian 13) rejects the name; `postgres:17-bookworm` (Debian 12) accepts it.
> - **The story is "works on my machine".** The developer's compose file uses bookworm, production uses trixie. The capsule records the production *environment*, including the exact DB image, and rebuilds that. This is workstream U, in `apps/umami-capsule/`.

Ledgerly is a Node 22 + Postgres billing app with tenants, plans, subscriptions, coupons and an invoice preview.

- The process keeps an **in-memory price cache** per tenant. It fills on the first invoice preview.
- The bug follows this sequence for one tenant:
  1. Tenant `Kobe Coffee` uses currency **JPY**, which has no minor units, and has a 15% coupon.
  2. `GET /api/invoice/preview` loads the **Pro** price into the cache.
  3. `POST /api/subscription/plan {plan:"starter"}` downgrades the plan mid-cycle. The DB changes, but **the cache is not invalidated**.
  4. `GET /api/invoice/preview` computes proration from the stale Pro price, then applies the ×100 minor-unit factor, which is wrong for JPY. The credit is larger than the charge, so `assertNonNegative` throws `InvoiceTotalNegativeError`, and the route returns a 500.
- A fresh process on the same DB does **not** crash, because its cache is cold. That is why "can't reproduce locally" is true. Only the request trail plus memory reproduces it.
- The fix is in two parts: invalidate the cache on plan change, and use the currency exponent table. Tests cover both.

Synthetic data only: 6 tenants, made-up names, `@example.com` emails, and test card stubs.

---

## 3. Architecture

```
 PRODUCTION (any host: Node server, CF Worker, Lambda)
 ┌──────────────────────────────────────────┐
 │ app + @bugfork/sdk                       │
 │  • trail ring-buffer (last N reqs/session)│
 │  • on error: collect → REDACT → sign     │──── HTTPS POST bundle.json ───┐
 │  • adapters: express, sentry, posthog,   │                               │
 │    cloudflare, lambda, otel              │                               ▼
 └──────────────────────────────────────────┘          CAPSULE SERVICE (on the Virtax host)
                                                       ┌────────────────────────────────────┐
                                                       │ ingest → store bundle (TTL 7 d)    │
                                                       │ build: image for app@commit        │
                                                       │ boot microVM (egress OFF)          │
                                                       │ seed state → replay trail+trigger  │
                                                       │ verify fingerprint == original     │
                                                       │ capture POINT  "cap_<id>"          │
                                                       │ fork on demand  (0.1 s)            │
                                                       └──────┬───────────────┬─────────────┘
                                                              │               │
                                                Bugfork MCP server      Bugfork CLI / console
                                                (agent: replay, exec,   (human: open, shell,
                                                 read, write, reset,     timeline, redaction
                                                 diff)                   report)
```

The key design choice is that **the agent's brain stays outside the VM and its hands go inside.** The model runs on the host or laptop. Its tools call `machine.exec` and `machine.fs` on the fork through the Virtax SDK. So the fork needs **no egress at all** (`egress: false`) and **no API keys**. This works with any MCP-capable agent: Claude Code, Codex, Cursor.

### 3.1 Bundle v1, the contract between the SDK and the service

```jsonc
{
  "version": 1,
  "id": "cap_…",                         // ulid
  "createdAt": "ISO",
  "app": { "name": "ledgerly", "commit": "a1b2c3…", "runtime": "node22" },
  "error": { "name": "InvoiceTotalNegativeError", "message": "…", "stack": "…",
             "fingerprint": "sha1(name + first in-app frame file:fn)" },
  "trigger": { "method": "GET", "path": "/api/invoice/preview", "query": {}, "headers": {…allowlisted}, "body": null },
  "trail":   [ { "method", "path", "query", "body", "status", "at" } ],   // same session, ≤ 20, redacted
  "state":   { "tables": { "tenants": [ … ], "subscriptions": [ … ], "coupons": [ … ] },
               "flags": { … }, "config": { …non-secret keys only } },
  "redaction": { "policy": "default-v1", "kept": [...], "pseudonymised": [...], "dropped": [...] },
  "trace": { "source": "sentry|posthog|otel|none", "id": "…" },
  "signature": "hmac-sha256(base64)"     // shared ingest secret, never inside the VM
}
```

- **State providers:** the app registers `capsule.state("tenant", async (ctx) => rows)`. Only rows tied to the failing tenant or user are collected. A full DB dump is never taken.
- **Replay contract:** the app image supports `CAPSULE_MODE=replay`. This mode turns on `POST /__capsule/seed`, which is protected by a token and only exists in replay mode. It also turns off outbound integrations (email, Stripe, webhooks), replacing them with recorders.

### 3.2 Redaction policy default-v1. Deny by default.

| Class | Rule |
|---|---|
| Secrets (env, headers `authorization`, `cookie`, `x-api-key`, anything matching key/token/secret/password) | **Dropped**, never serialised |
| Payment data (PAN, CVV, IBAN) | **Dropped**. Card fields become `{brand, last4: "4242"}` test stubs |
| Direct identifiers (email, name, phone, address, IP) | **Pseudonymised**: a deterministic fake from HMAC(id), so joins still work |
| IDs / foreign keys | Kept, or consistently re-mapped |
| Business fields the app marks `keep` (currency, plan, amounts, flags) | **Kept**. These are what reproduce the bug |
| Unknown free-text fields | Dropped unless allowlisted |
| Flagged tables (health, special category) | The SDK refuses to collect them |

---

## 4. Safety and regulation: what we must be careful about

*Engineering notes, not legal advice.*

1. **We never snapshot production.** Taking a memory point of a prod process would capture every customer's data and every secret in RAM. Capsule instead rebuilds from a minimal, redacted bundle, so the VM's memory only ever holds redacted data. This is the core privacy argument and should be said in the video.
2. **GDPR:**
   - **Data minimisation, Art. 5(1)(c):** only rows linked to the failing request are kept.
   - **Storage limitation, Art. 5(1)(e):** a TTL deletes the bundle, point and forks. The default is 7 days.
   - **Privacy by design, Art. 25:** deny-by-default redaction.
   - **Security, Art. 32:** pseudonymisation, encryption at rest, signed bundles.
   - Pseudonymised data is **still personal data** (Recital 26). It needs a lawful basis: legitimate interest in fixing faults, stated in the privacy notice. It also needs a DPA if someone else hosts Capsule. Model providers that see code or state are sub-processors; use zero-retention API terms.
3. **Right to erasure (GDPR Art. 17, CCPA/CPRA):** bundles are indexed by a hashed subject ID. `bugfork purge --subject <id>` deletes bundles, points and forks.
4. **PCI DSS:** card data must never be stored after authorisation, so we drop it at the SDK, before the network.
5. **HIPAA and other special-category data:** out of scope. The SDK refuses to collect flagged tables.
6. **Secrets:** they are never copied. The replay image runs with fake config and turns off outbound integrations. Forks have `egress: false`. The agent's model keys stay on the host.
7. **Audit:** every `open`, `fork` and `agent` call is logged with who, when and which capsule. This supports SOC 2 evidence.
8. **Consent mode (optional):** an in-app "Send a copy to support" button lets the user approve a richer capture. This is the original idea title, and it works well as a second, user-initiated trigger.
9. **Virtax quirks to handle:**
   - Forks do not inherit egress, so we must always pass `egress: false` explicitly.
   - Issue #2352: forks keep a stale machine-id. Our replay does not depend on it, but we note it.

---

## 5. Repo layout (new public repo `bugfork`)

```
bugfork/
  apps/ledgerly/          demo app: Node 22 + Hono + Postgres, Dockerfile (single image: node + postgres), tests, seed
  packages/sdk/           @bugfork/sdk: core, redaction, trail, bundle, adapters/{express,sentry,posthog,cloudflare,lambda,otel}
  packages/service/       Bugfork service + CLI: ingest HTTP, store, virtax orchestration (build→seed→replay→verify→point→fork), TTL, purge, audit
  packages/mcp/           Bugfork MCP server: capsule_list, capsule_fork, capsule_replay, capsule_exec, capsule_read, capsule_write, capsule_reset, capsule_diff
  apps/console/           small web UI: capsule list, timeline with real timings, redaction report
  infra/                  virtax single-node cluster.toml for a boxd host, bootstrap scripts
  README.md               what / how to run / what is new during hackathon
```

**Local development costs €0.** `virtax/testing` ships a fake control plane, so the service and MCP can be built and tested on a Mac without any VM. Only integration and recording need the boxd host.

---

## 6. Who builds what (parallel; each has clear inputs and outputs)

| # | Workstream | Implementer | Done means |
|---|---|---|---|
| A | `apps/ledgerly` + bug + seed + replay mode + Dockerfile + tests (bug test fails, fix test passes on fix branch) | Sonnet 5.5 subagent | `docker compose up` locally; scripted 3-request sequence gives the 500; fresh process with same DB does not |
| B | `packages/sdk` + redaction + 6 adapters + unit tests | **gpt-6.3-astra** (Codex) | Express example produces a valid, signed bundle v1 for the Ledgerly error; redaction tests for every class |
| C | `packages/service` (orchestration on `virtax` SDK, tested against `virtax/testing`), ingest, TTL, purge, audit, CLI | Sonnet 5.5 subagent | `bugfork reproduce bundle.json` passes against the fake control plane; real run deferred to integration |
| D | `packages/mcp` + `apps/console` | **gpt-6.3-astra** (Codex) | MCP works in Claude Code against a fake or local backend; console renders timeline + redaction report |
| E | Integration on boxd host, recording, README, video script | Opus (me) | End-to-end run on real Virtax with real timings captured |

There is no newer Terra model: Codex offers `gpt-6.1-terra`, but the newest is **`gpt-6.3-astra`**, so B and D use that.

---

## 7. boxd budget (€30)

- **Kill test first (≈1 h):** one machine at 4 vCPU / 16 GiB with `--auto-destroy-timeout 14400` (4 h hard stop) and auto-suspend left on.
  - Check that `/dev/kvm` exists and kernel ≥ 6.17.
  - Read `install-vx.sh` and the installer, then run `virtax-install` single-node.
  - Run the fork test: memory survives the fork, the original keeps running, egress is off on the fork, and check the machine-id.
  - Then check `boxd manage usage` for the real hourly burn rate before doing anything more.
- If the kill test fails (no nested KVM or kernel too old), fall back to a **recorded demo with the fake control plane plus real timings from Virtax docs**. The organisers said a running server is not required. The pitch stays the same; we just say it plainly.
- All code work runs locally for €0. The host only runs during integration and recording sessions. Suspend it between sessions and destroy it after recording.

---

## 8. Schedule

| Day | Work |
|---|---|
| **30 Dec** (today) | Plan ✓ · start A–D in parallel · boxd kill test |
| **31 Dec** | A–D done locally · E: deploy on host, first real end-to-end capsule |
| **1 Jan** | Polish console + MCP flow with Claude Code · README · dry-run the video script · record takes |
| **2 Jan** | Edit video (≤180 s) · public repo · submit by 18:00 CET · post in Discord |

## 9. Risks

| Risk | Mitigation |
|---|---|
| Nested KVM / kernel on boxd does not work | Kill test first; fallback in §7 |
| Building an OCI image on the host needs a registry | Run a local `registry:2` on the host, or push the demo image to a public GHCR in advance |
| Replay is not deterministic (time, random) | Replay mode freezes the clock to `bundle.createdAt` and seeds RNG |
| Over-scoping adapters | Express is the only adapter that must be real. Each of the others is a thin mapper with a unit test |
| Looks like the agent-sandbox entries | Lead with *production bug → exact state*, redaction and the MCP reset. Never "parallel agents" |
