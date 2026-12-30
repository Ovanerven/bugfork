# Repro Capsule in 170 seconds

Use the synthetic Umami deployment on Virtax for the console shots. Cut to the [recorded Claude Code session](../infra/killtest/claude-code-live-run.jsonl) for the investigation. Label those cuts **Recorded live · 6.6 min condensed**. The [measurements](../infra/killtest/RESULTS.md) come from nested KVM on boxd. Keep the timer visible for a fresh run and use its actual values. Never overlay measured times on the simulated demo.

## Before recording

- Follow [host setup](../infra/bootstrap-host.md) and [Umami setup](../apps/umami-capsule/DEMO.md). Build the same image for capture and replay. On the host, configure the synthetic app to sign with the service’s ingest key. Run `apps/umami-capsule/scripts/seed-demo.sh` from the repo root. Keep the service, keys and shell setup off camera.
- Use the [real console setup](../README.md#run-it-for-real-on-virtax) on the laptop. Open `http://127.0.0.1:4310/` at 1920 × 1080 with the browser chrome hidden. Keep the URL free of a capsule ID until the new capture arrives.
- Prepare a separate terminal at the repo root with `jq`. These helpers select specific lines from the original stream and print only the relevant tool text. Run them once in that shell.

```sh
run=infra/killtest/claude-code-live-run.jsonl
capsule_line() { sed -n "${1}p" "$run"; }
capsule_result() { capsule_line "$1" | jq -r '.message.content[0].content[0].text'; }
capsule_stdout() { capsule_result "$1" | jq -r '.stdout'; }
```

## Shot list

### 0:00–0:13 · Production returns 500

Run `apps/umami-capsule/scripts/trigger.sh prod`. Hold on **HTTP 500**. Cut to the Umami pageviews request in the console header.

“One browser asks for a chart in Buenos Aires. Production fails. The developer runs the same version and gets a chart.”

### 0:13–0:32 · What crossed the boundary

If capturing to disk only, run `capsule reproduce "$(ls -t apps/umami-capsule/.local/prod/cap_*.json | head -1)"` on the configured host. Skip this if the SDK already posted the bundle.

In the console select **umami → Bundle**. Highlight `trigger.query.timezone` and `environment.services[0].image`. Switch to **Redaction**. Hold on the kept timezone, pseudonymised website name and dropped authorization header.

“We never snapshot production. The SDK signs a small bundle. This one has three rows, including a count and seed for synthetic events.”

### 0:32–0:54 · Rebuild and match

Open **Timeline**. Follow **Import image → Boot microVM → Seed state → Replay requests → Match fingerprint → Capture point**. Frame **egress off**, **HTTP 500** and **c14432716c**. Use the warm-cache table in [RESULTS.md](../infra/killtest/RESULTS.md) for a measured cutaway.

“Virtax boots the same build offline. The replay has to hit the same error before we save a point. This took about eleven seconds warm. A cold image import alone costs about seventy-two seconds.”

### 0:54–1:12 · Works on my machine

Split the earlier production terminal with `apps/umami-capsule/scripts/trigger.sh dev`. Hold **500** beside **200**. Show the README’s **One bundle, two outcomes** table for the controlled rebuild comparison.

“Same Umami, same Postgres 17.12. Debian 12 accepts the older spelling. Debian 13 only knows America/Argentina/Buenos_Aires here.”

### 1:12–2:05 · Claude Code investigates the fork

Cut to the recorded run. Use the following extracts in order. Line numbers refer to the unmodified JSONL.

```sh
# 1:12–1:23 • Show → fork → replay
sed -n '9p;11p;13p' "$run" | jq -r '.message.content[0].name'
capsule_result 9 | jq '{status,reproduced,fingerprint}'

# 1:23–1:36 • Hypothesis and live database
capsule_line 21 | jq -r '.message.content[0].text'
capsule_stdout 23 | grep -E 'Raw query failed|America/Argentina/Buenos_Aires|PostgreSQL 17' | head -4

# 1:36–1:49 • Enumerate aliases and inspect the picker
capsule_stdout 33 | grep -E '^accepted by Intl|^of which offered'
capsule_line 71 | jq -r '.message.content[0].text' | grep 'Who is affected'

# 1:49–2:05 • Inspect offsets and compare both patches
capsule_stdout 40 | grep -E '^ Asia/(Jayapura|Pontianak)'
grep -H "^-.*Asia/Jayapura" infra/killtest/claude-code-fix.patch apps/umami-capsule/patches/upstream-fix.patch
```

Let the agent’s words stay on screen. “Strong suspicion: a legacy timezone alias that ICU accepts but this Postgres image doesn't. I'll check that against the live state.”

Narrate the discovery. “The agent found 113 rejected names. Eighteen are in Umami’s own picker. It also spotted Jayapura getting shifted from UTC+9 to UTC+7. Upstream removed exactly the same line.”

### 2:05–2:25 · Check the fix

Show the recorded tool calls, separate class test, verdict and changed files. Use **Check fix** on the real timeline if the original record is available.

```sh
sed -n '131,133p' "$run" | jq -r '.message.content[0].name'
capsule_stdout 61 | grep '^accepted 597'
capsule_result 63 | jq '{passed,reproduced,status,ms}'
capsule_result 64 | grep '^diff --git'
```

“Verify rebuilt, seeded and replayed the request. HTTP 200 in 36.8 seconds. That verdict covers one trigger. A separate test checked all 597 names with zero rejections.”

Hold **25 turns · 24 tool calls · $1.06 API cost** over the diff.

### 2:25–2:40 · Back to the failure

Cut back to the real host. This is a separate clean reset, outside the recorded agent run. Pick the new captured ID from `capsule list`, then use a disposable fork.

```sh
capsule list
read -r id
machine=$(capsule fork "$id" | head -1)
capsule reset "$machine"
```

Hold the CLI digits and **Timeline → Reset fork**. The measured 4 vCPU / 4 GiB reset was **278 ms**, about 0.3 seconds. Show the time actually returned on the day.

“The point is intact. Another attempt starts from the same failing memory and database.”

### 2:40–2:50 · Drop it in

Show **README → Drop capture into your app → Express** at large type. Hold the three lines for a beat, then finish on `npm install && npm run demo` with **Node + npm · simulated VM**.

“Put the hook around your routes. Give the next bug report to a developer or an agent as a running machine.”
