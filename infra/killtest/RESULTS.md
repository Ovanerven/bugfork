# Virtax kill test: real run, 2026-12-30

Host: boxd VM, 2 vCPU / 8 GiB, Ubuntu 24.04, kernel 6.18.0-boxd7, x86-64, nested KVM. Virtax 0.1.28 single-node (virtax-install). SDK virtax@0.1.28.

| step | result |
|---|---|
| image node:22-alpine (first pull) | 8828 ms |
| create + until running | 1797 ms |
| in-memory counter in source | 5 |
| source egress (egress: true) | REACHED example.com |
| capture point (wait) | **443 ms** |
| disk copy of point boot | 3 ms |
| create fork (egress: false) + until running | **179 ms** |
| fork counter | **6**: process memory survived the fork |
| source counter after fork | 6: source keeps running independently |
| fork egress (egress: false) | **BLOCKED** by name and by IP 1.1.1.1 |
| second fork from same point ("reset") | **177 ms**, counter 6 again |
| machine-id (#2352) | alpine has none; not tested |

Script: `killtest.mjs`. Host firewall: Docker's FORWARD DROP needed the two DOCKER-USER rules the installer printed, so egress on/off above is Virtax's own enforcement.

# First real end-to-end run: Umami #4739, 2026-12-30 (same host)

Production: Umami 3.4.1 + our SDK patch (Docker on the host) with `postgres:17.12-trixie`. A synthetic demo user requests pageviews with `timezone=America/Buenos_Aires`, and Umami returns HTTP 500. The SDK posts a signed, redacted bundle to the Bugfork service. The service rebuilds the bug on Virtax:

| step | ms | note |
|---|---|---|
| ingest | 1 | HMAC verified |
| image | 74 887 | first pull of the 3.7 GB replay image from the host registry (cached afterwards) |
| boot | 2 319 | microVM, **egress off** |
| seed | 7 045 | 3 rows in 3 tables (redacted) |
| replay | 1 985 | trigger returns **500** |
| verify | 0 | **same fingerprint** c14432716c367d479d0972fc79c23348d9eac8b8 |
| capture | 2 001 | point pnt_d0fab58494c3311e4f42 |

Agent flow over the service API (what the MCP tools call):

| call | result |
|---|---|
| fork | 748 ms (API round trip incl. disk copies) |
| replay | 500, same fingerprint, `reproduced: true` |
| exec `psql -h 127.0.0.1 … pg_timezone_names ilike '%buenos%'` | only `America/Argentina/Buenos_Aires` (Debian 13.8): the cause |
| exec `curl https://example.com` | **BLOCKED** |
| apply upstream fix (cebd7319da, backported) | ok |
| verify | **passed**, 200, total 80.5 s (78.8 s is the Next rebuild at 2 vCPU, nested) |
| diff | the TIMEZONE_LEGACY patch |
| reset (clean) | 384 ms |

Cost so far for the whole session (install, kill test, builds, run): about €0.01 by boxd's meter (metering lags up to 25 min).
Service port 8787 and Virtax API 7400 are not reachable from the public IP (checked from outside).

# Variation tests (same session)

**1. Environment contrast.** One bundle, two rebuilds:
- Rebuilt on the recorded prod DB image (`postgres:17.12-trixie`, Debian 13): replay returns **500**, same fingerprint, REPRODUCED.
- Rebuilt on the dev DB image (`postgres:17.12-bookworm`, Debian 12): replay returns **200**, NOT REPRODUCED.

So the bug lives in the environment.

**2. Narrow vs upstream fix.**
- Mapping only `America/Buenos_Aires` passes verify.
- Inside the fork, `psql` shows these are also REJECTED on this DB: Cordoba, Mendoza, Catamarca, Jujuy, Rosario, Asia/Saigon and Europe/Kiev.
- The upstream fix (cebd7319da) covers all 8.
- A pass on the reported value is not the same as fixing the class of bug.

**3. Sizes.** The host was resized from 2/8 to 4/16 (reboot; the point survived; run `infra/after-boot.sh` afterwards). Results:

| capsule VM | verify (Next rebuild) | fork | reset |
|---|---|---|---|
| 2 vCPU / 2 GiB (host 2/8) | 80.5 s | 748 ms | 384 ms |
| 2 vCPU / 2 GiB (host 4/16) | 82.5 s | 739 ms | 241 ms |
| 4 vCPU / 4 GiB (host 4/16) | 50.1 s, then 36.8 s in the agent run | 348 ms | 278 ms |

The host size alone changes nothing. The capsule VM size is what matters.

**4. Claude Code, live, through the Bugfork MCP server.** It had only the capsule tools, and the fork has no egress. The prompt said only "charts empty, can't reproduce on dev".
- The run took 25 turns, 24 tool calls, 6.6 min and $1.06 of API cost.
- It worked through show, fork, replay (500), and exec (reading code, `psql` against the live DB, a script that enumerates every timezone name Umami accepts against this Postgres). It then edited, ran a class test (597 accepted, 0 rejected), ran verify (**passed**, 200, 36.8 s) and took the diff.
- Its diagnosis: Debian 13 moved legacy zone links to `tzdata-legacy`. Umami accepts 113 names that this Postgres rejects, and 18 of them are in Umami's own picker.
- It also found that `Asia/Jayapura → Asia/Pontianak` is a wrong mapping (UTC+9 vs UTC+7). The **upstream fix removes exactly that line too**.
- Files: `claude-code-live-run.jsonl` (full stream) and `claude-code-fix.patch`.

**Image import (resolved).** The 72 s image step is a cold-cache cost: it happens on the first import after the worker (re)starts, not on every capsule. With a warm cache, `image.oci` takes 38–44 ms, and a fresh capsule went from ingest to point in **about 11 s**:

| step | ms |
|---|---|
| ingest | 1 |
| image | 44 |
| boot | 2 855 |
| seed | 3 307 |
| replay | 2 944 |
| verify | 0 |
| capture | 2 122 |

`bugfork serve` now warms the cache at start for the commits in `BUGFORK_PREWARM_COMMITS`, so the first capsule after a reboot is fast too.

A disk copied from an image keeps the image's OCI defaults: a machine booted from the copy ran the entrypoint, and the health check passed.
