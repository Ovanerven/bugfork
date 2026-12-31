# Measured results

Setup for everything here: Virtax 0.1.28, nested KVM on one boxd VM (4 vCPU, 16 GiB), x86-64. Tables say when and how often they were measured. The raw log of 30 Dec 2026 is [infra/killtest/RESULTS.md](../infra/killtest/RESULTS.md). More bugs: [BUGS.md](BUGS.md). The demo (`npm run demo`) does not use these numbers. Its timings are simulated.

## Current code: isolation, fork and reset

Measured 31 Dec 2026 with the recorded Umami bundle and a 2 vCPU / 2 GiB capsule VM. Each machine now has its own network, which is made before the machine. Script: [infra/live-check.ts](../infra/live-check.ts).

| | Median | Range | Runs | Service code |
| --- | ---: | ---: | ---: | --- |
| Fork | 521 ms | 444 to 1,061 ms | 7 | 4f05cec |
| Fork | 563 ms | 469 to 836 ms | 7 | e594a93 |
| Reset | 418 ms | 266 to 465 ms | 7 | 4f05cec |
| Reset | 734 ms | 628 to 775 ms | 7 | e594a93 |

We did not look into why the second set of resets was slower.

| Check | Result |
| --- | --- |
| Another fork of the same capsule connects to a listener in a fork | Timeout |
| A source machine connects to it | Timeout |
| A fork of another capsule connects to it | Timeout |
| The fork itself connects to it (control) | Connected |
| A fork connects to 1.1.1.1:443, and to example.com | Timeout, name not found |
| Fork after the source machine and its network are gone | Same failure |
| Networks | One per machine, none left after resets and purge |
| Size | 2 CPUs and 1,969 MiB seen by the guest, for a matched 2 CPUs and 2,048 MiB |
| What does the bug need? | `environment`: the developer's image answered 200 |

**Image import.** Virtax imports an image again when no disk of it is left. The service therefore keeps one disk of each configured image (since e594a93). Single runs, the Payload image: import 35.2 s without a kept disk and 51 ms with one. The control run on the developer's image went from 26.5 s to 5.6 s. With the 3.7 GB Umami image that control took 128.6 s before and 13.2 s after. Script: [infra/image-check.ts](../infra/image-check.ts).

**Bursts, purges and crashes.** Checked with the OpenPGP.js bundle and code e594a93. Script: [infra/crash-check.ts](../infra/crash-check.ts).

| Check | Result |
| --- | --- |
| 25 equal errors at once | One capsule, one point, 25 occurrences |
| Purge while a control run has its machine | No machine, point, network or unkept disk left |
| Kill the service during a rebuild, then start it again | The capsule is marked as failed, and its machine, network and disk are removed |

## A failure that needs earlier requests: Ledgerly

Ledgerly is our own sample app. Its preview page fails only after an earlier request filled a cache in memory. Measured 31 Dec 2026 on a 2 vCPU / 1 GiB capsule VM, two capsules from one recorded failure.

| | Result |
| --- | --- |
| Rebuild | Same fingerprint, both times |
| Verdict | `history`: without the earlier requests, the same request answered 200 |
| Ingest to point | 9.9 s and 6.5 s |
| Extra point for that control run | 2,384 ms and 395 ms, included above |
| Fork | Median 227 ms, 199 to 253 ms, 7 runs |
| Reset | Median 211 ms, 190 to 271 ms, 7 runs |
| Replay in a fork | 500, same fingerprint |
| Same rows, app restarted, trigger only | 200. The failure is in the memory of the process, and the fork keeps it. |
| Verify with the fix | Passed, 200, 1.7 s |

## Bug: Umami 3.4.1, issue #4739

Umami 3.4.1 accepts the browser timezone `America/Buenos_Aires`. The Postgres 17.12 image on Debian 13 does not know that name. Debian 13 moved legacy zone links to the `tzdata-legacy` package. The Debian 12 image still knows the name.

| Rebuild from one bundle | Database image | Response | Result |
| --- | --- | --- | --- |
| Production, Debian 13 | `postgres:17.12-trixie` | 500 | Same fingerprint |
| Development, Debian 12 | `postgres:17.12-bookworm` | 200 | Not reproduced |

## Bundle to point

Single runs, 30 Dec 2026.

| Step | First run (ms) | Warm cache (ms) | Note |
| --- | ---: | ---: | --- |
| Ingest | 1 | 1 | HMAC signature checked |
| Import image | 74,887 | 44 | 3.7 GB replay image |
| Boot microVM | 2,319 | 2,855 | Egress off |
| Seed | 7,045 | 3,307 | 3 rows in 3 tables |
| Replay | 1,985 | 2,944 | HTTP 500 |
| Match fingerprint | 0 | 0 | `c14432716c367d479d0972fc79c23348d9eac8b8` |
| Capture point | 2,001 | 2,122 | Ready to fork |

A cold image import takes about 72 s. This occurs on the first import after the worker starts. Cached imports took 38 to 44 ms. With a warm cache, one capsule went from ingest to point in about 11 s. Set `BUGFORK_PREWARM_COMMITS` to import the image when the service starts.

## Machine size

Single runs, 30 Dec 2026, before each machine had its own network. The fork and reset times above replace these.

| Capsule VM | boxd host | Verify (includes Next.js rebuild) | Fork | Reset |
| --- | --- | ---: | ---: | ---: |
| 2 vCPU / 2 GiB | 2 vCPU / 8 GiB | 80.5 s | 748 ms | 384 ms |
| 2 vCPU / 2 GiB | 4 vCPU / 16 GiB | 82.5 s | 739 ms | 241 ms |
| 4 vCPU / 4 GiB | 4 vCPU / 16 GiB | 50.1 s, then 36.8 s in the agent run | 348 ms | 278 ms |

The host size alone did not change the results. The capsule VM size did.

## Claude Code in an offline fork

Claude Code had only the capsule MCP tools. The fork had no egress. The prompt said only "charts empty, can't reproduce on dev".

| Item | Result |
| --- | --- |
| Cost | 25 turns, 24 tool calls, 6.6 min, $1.06 API cost |
| Investigation | Replayed the 500. Queried the live Postgres in the fork. Found 113 names that Umami accepts and this Postgres rejects. 18 of them are in the Umami timezone picker. |
| Second bug | `Asia/Jayapura` (UTC+9) mapped to `Asia/Pontianak` (UTC+7). The upstream fix also removes that mapping. |
| Check | A separate timezone test accepted 597 names with 0 rejections. `capsule_verify` passed with HTTP 200 in 36.8 s. |

Files: [full agent run](../infra/killtest/claude-code-live-run.jsonl), [agent patch](../infra/killtest/claude-code-fix.patch), [upstream commit cebd7319da](https://github.com/umami-software/umami/commit/cebd7319da).

## Fork isolation test

Before the Umami run, a kill test checked the Virtax primitives with `node:22-alpine`. A fork started in 179 ms and kept the in-memory counter of the source process. The source kept running. Egress from the fork was blocked by name and by IP. A second fork from the same point started in 177 ms. Script: [infra/killtest/killtest.mjs](../infra/killtest/killtest.mjs).

## What a pass means

- Replay sends only the trigger request to the running process. It does not load edits.
- Verify restarts the app with the edited code, seeds again and replays the trail and the trigger.
- Only the trigger response sets the result. It passes with a 2xx or 3xx response and without the original fingerprint. A 4xx fails, unless you tell verify to expect that status. The runs of 30 Dec used an older rule that also passed a 4xx.
- A patch that maps only `America/Buenos_Aires` passed verify. Seven other names still failed on this database. A pass on the reported value does not prove that the class of bug is fixed. Check the response content and run broader tests before you ship.

## Same bug class in other projects

The Debian 13 timezone change also causes open issues in other projects:

| Project | Issue |
| --- | --- |
| Reactive Resume | [#4184](https://github.com/reactive-resume/reactive-resume/issues/4184) Legacy timezones break AI usage query |
| Silo | [#7223](https://github.com/Silo-Server/silo-server/issues/7223) Admin Insights returns HTTP 500 for `Asia/Calcutta` |
| AutoGPT | [#18010](https://github.com/Significant-Gravitas/AutoGPT/issues/18010) Saving a legacy timezone name returns 500 |
| docker-library/postgres | [#1355](https://github.com/docker-library/postgres/issues/1355) Obsolete time zones not recognized anymore |
