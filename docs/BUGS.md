# Real bugs that need a certain environment

Twenty bugs from public issue trackers that depend on something outside the code: the environment, an earlier request, or the stored data. Bugfork rebuilt each one from a bundle on a real Virtax host, and got the same fingerprint as the original failure.

Measured 31 Dec 2026. How to run them: [apps/bugs](../apps/bugs/README.md). Raw results: [infra/runs](../infra/runs).

| # | Bug | In five seconds | What has to match | Fixed by a coding agent |
| --- | --- | --- | --- | --- |
| 1 | [Umami #4739](https://github.com/umami-software/umami/issues/4739) | A visitor in Buenos Aires gets empty charts, because the newer Postgres image dropped the old name of their time zone. | Database image | Yes |
| 2 | [RSSHub #23332](https://github.com/DIYgod/RSSHub/issues/23332) | The parser reserves 6 GB to read one line, and a 2 GB server refuses. | Machine size | Yes |
| 3 | [Payload CMS #14867](https://github.com/payloadcms/payload/pull/14867) | Drag one card to the top, then drag another: error 500. The production database sorts `Zz` after `a0`, the developer's does not. | Database sort order | Yes |
| 4 | [OpenPGP.js #1732](https://github.com/openpgpjs/openpgpjs/issues/1732) | A Node security patch, 20.11.0 to 20.11.1, turned off the way this library decrypts. | Runtime patch version | Yes |
| 5 | [aurral #3055](https://github.com/lklynet/aurral/pull/3055) | Your profile page fails because the server's `TZ` variable is set to nothing. | One empty setting | Yes |

This is also the order we suggest for the README and the video. Umami has the clearest user and the longest record. RSSHub is the one that a container limit does not show.

## Fifteen more

The same check, without agent runs. In each one a fix passed verify.

| # | Bug | What the user sees | Cause | What has to match |
| --- | --- | --- | --- | --- |
| 6 | [LobeHub #7518](https://github.com/lobehub/lobehub/issues/7518) | Every page is an error 500 for visitors from Chile. | Chile got a new time zone in 2025, and an older Node version does not know it. | Time zone data |
| 7 | [Kysely #843](https://github.com/kysely-org/kysely/issues/843) | The first deployment works, every later one fails. | The production database ignores `-` and `.` when it sorts names, so it returns the migrations in another order. | Database sort order |
| 8 | [Luxon #1675](https://github.com/moment/luxon/issues/1675) | Users who write in Tamil cannot make an appointment. | Node 22 has newer language data, which changed the Tamil words for AM and PM. | Language data |
| 9 | [Powertools for AWS Lambda #2851](https://github.com/aws-powertools/powertools-lambda-typescript/issues/2851) | Every order fails, because the logger does. | The AWS base image sets `TZ=:/etc/localtime`, which JavaScript does not accept as a time zone. | One setting |
| 10 | [NextAuth.js #4363](https://github.com/nextauthjs/next-auth/issues/4363) | The sign-in page fails with "Invalid URL". | `VERCEL_URL` is set, but empty, and next-auth uses the empty text as an address. | One setting |
| 11 | [Node.js #64144](https://github.com/nodejs/node/issues/64144) | A Node security update breaks calls to an IPv6 server. | `tls.checkServerIdentity()` no longer matches an IPv6 address in a certificate. | Node version |
| 12 | [node-fetch #1735](https://github.com/node-fetch/node-fetch/issues/1735) | The second call to the same server fails with "socket hang up". | node-fetch asks to close the connection, and Node 19 and later use it again. | Node version |
| 13 | [Datadog dd-trace #2484](https://github.com/DataDog/dd-trace-js/issues/2484) | The monitoring library breaks every request after a Node update. | dd-trace calls `performance.now` without its object, and Node 19 and later refuse that. | Node version |
| 14 | [Hono node-server #408](https://github.com/honojs/node-server/issues/408) | Every sign-out fails after a Node update. | Node 26.11 reads `duplex` on the request object of @hono/node-server and refuses it. | Node version |
| 15 | [Node.js #65601](https://github.com/nodejs/node/issues/65601) | Sensor uploads fail after a Node update. | Node 26.8 made the shared buffer pool 65,599 bytes, which is not a multiple of 4. | Node version |
| 16 | [Node.js #60507](https://github.com/nodejs/node/issues/60507) | Files with more than 1,025 lines cannot be imported. | Since Node 24.2, `readline` closes while the loop still has lines to read. | Node version |
| 17 | [Node.js #45171](https://github.com/nodejs/node/issues/45171) | Every report fails with "Invalid time value". | Node 19.1 puts a special space before AM and PM, and then cannot read its own date text. | Node version |
| 18 | [Hono node-server #400](https://github.com/honojs/node-server/issues/400) | A badge works once, then fails for everyone. | The server writes `Content-Length` into the headers object that the app uses again. | Earlier request |
| 19 | [Immich #15686](https://github.com/immich-app/immich/issues/15686) | After deleting some photos, the Albums page stops working. | One album holds only photos that are in the trash, so the query returns no numbers for it. | What is in the database |
| 20 | [Web-Check #157](https://github.com/Lissy93/web-check/issues/157) | Behind a Traefik proxy, every page answers 500. | The proxy adds `X-Forwarded-Port`, and the server puts that port after a host that already has one. | A header from the proxy |

What is real here:

- **Immich** is the published 1.125.3 image, with its database inside. **Web-Check** is the app, built from source.
- **LobeHub** is the original file with the bug, in a small service we wrote.
- **The others** are the real library or the real Node version, in a small service we wrote. We made these services to show the bug. They are not somebody's production system.

What Bugfork said about the cause:

- For 12 of the 15 it answered `environment`: the same request works in the developer's image.
- For Hono #400 it answered `history`: the request works without the earlier one.
- For Web-Check it answered `not-isolated`, and for Immich it had nothing to compare. The environment is not the cause of these two. The cause is in the captured rows and in the request, and both are in the bundle. In our local check the request works when the photo is not in the trash, or without the proxy's header.

NextAuth.js needed two fixes in the real project. The first one still fails here, and verify notices.

| Bug | Boot | Capture | Fork, median (range) | Reset, median | Verify |
| --- | ---: | ---: | ---: | ---: | ---: |
| LobeHub #7518 | 1,769 ms | 348 ms | 241 ms (196 to 531) | 207 ms | 1.2 s |
| Kysely #843 | 1,908 ms | 2,947 ms | 248 ms (199 to 1,138) | 255 ms | 1.9 s |
| Luxon #1675 | 1,794 ms | 455 ms | 197 ms (176 to 231) | 194 ms | 1.3 s |
| Powertools for AWS Lambda #2851 | 1,805 ms | 496 ms | 277 ms (190 to 372) | 257 ms | 1.9 s |
| NextAuth.js #4363 | 1,755 ms | 368 ms | 198 ms (182 to 229) | 200 ms | 1.8 s |
| Node.js #64144 | 1,886 ms | 878 ms | 200 ms (186 to 252) | 212 ms | 1.5 s |
| node-fetch #1735 | 1,840 ms | 1,528 ms | 309 ms (244 to 1,004) | 324 ms | 1.9 s |
| Datadog dd-trace #2484 | 2,071 ms | 570 ms | 228 ms (199 to 1,145) | 211 ms | 2.5 s |
| Hono node-server #408 | 3,144 ms | 3,433 ms | 242 ms (208 to 983) | 238 ms | 1.8 s |
| Node.js #65601 | 1,861 ms | 528 ms | 209 ms (186 to 224) | 235 ms | 1.6 s |
| Node.js #60507 | 1,862 ms | 740 ms | 217 ms (199 to 236) | 208 ms | 1.4 s |
| Node.js #45171 | 1,808 ms | 392 ms | 229 ms (201 to 280) | 218 ms | 3.0 s |
| Hono node-server #400 | 1,814 ms | 198 ms | 193 ms (160 to 211) | 250 ms | 1.6 s |
| Immich #15686 | 2,905 ms | 1,014 ms | 311 ms (302 to 1,175) | 236 ms | 6.4 s |
| Web-Check #157 | 2,165 ms | 391 ms | 220 ms (209 to 268) | 207 ms | 4.4 s |

1 GiB of memory and 2 CPUs. Fork and reset: 7 runs each. The other columns are single runs.

## What was checked for the first five

For all five, on Virtax:

- The failure was captured where it happened: in a container, or for RSSHub in a 2 GiB Virtax machine.
- The rebuild gave the same fingerprint. The same request answered 200 in the developer's environment, so Bugfork's verdict is `environment`.
- A fix passed verify in a fork, with the app restarted.

Umami's numbers are in [RESULTS.md](RESULTS.md). The other four, with 2 CPUs:

| Bug | Memory | Boot | Seed | Replay | Capture | Fork, median (range) | Reset, median (range) | Verify |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| RSSHub | 1,969 MiB | 2,179 ms | 13,390 ms | 461 ms | 2,872 ms | 316 ms (278 to 1,717) | 286 ms (238 to 336) | 17.5 s |
| Payload CMS | 1 GiB | 1,887 ms | 3,565 ms | 118 ms | 628 ms | 202 ms (183 to 221) | 231 ms (175 to 255) | 3.3 s |
| OpenPGP.js | 1 GiB | 1,795 ms | 1,210 ms | 272 ms | 330 ms | 208 ms (171 to 236) | 201 ms (164 to 255) | 2.5 s |
| aurral | 1 GiB | 1,871 ms | 3,795 ms | 630 ms | 717 ms | 276 ms (238 to 1,051) | 212 ms (189 to 336) | 5.0 s |

Fork and reset: 7 runs each. The other columns are single runs. Script: [infra/live-bug.ts](../infra/live-bug.ts).

## Agent runs

Claude Code with `claude-opus-5-6` and only the Bugfork tools, one run per bug. It got the complaint a user would send and the capsule id, not the cause. Each run ended with a passing verify.

| Bug | Turns | Time | API cost | What it did |
| --- | ---: | ---: | ---: | --- |
| Umami | 25 | 6.6 min | $1.06 | See [RESULTS.md](RESULTS.md) |
| RSSHub | 16 | 58 s | $0.37 | Turned the parser's raw transfer mode off, in one file |
| Payload CMS | 23 | 90 s | $0.68 | Gave the order column byte sorting when the app starts |
| OpenPGP.js | 13 | 51 s | $0.27 | Fell back to the library's own decryption. This is almost the upstream fix, which the model may have seen in training. |
| aurral | 13 | 42 s | $0.35 | Falls back to UTC when Node refuses the server's own time zone name |

The transcripts and patches are in [infra/runs](../infra/runs).

**Payload's own fix is not enough for old data.** The upstream patch changes how new sort keys are made. On a database that already holds the old keys, the same request still answers 500, so verify fails. The agent's patch works for the existing rows, and so does ours in [fix.patch](../apps/bugs/payload/fix.patch). Verify seeds the captured rows again, which is why it noticed.

## Would a container or a laptop be enough?

| Bug | Honest answer |
| --- | --- |
| Umami | Yes, once you know the right Postgres image. |
| RSSHub | Not with a container memory limit. The kernel compares the request with the machine's RAM and swap, not with the limit. On the 16 GB Linux host, a container limited to 768 MB answered 200. It needs a machine that is really small. |
| Payload CMS | Yes, once you know that the database image matters. Both images report the same collation, `en_US.utf8`. |
| OpenPGP.js | Yes, once you know the exact Node patch version. |
| aurral | Yes, once you know the variable is empty and not absent. |

In four of the five, a container would do after someone has found the cause. Bugfork's part is that the developer does not have to find it first.

None of the first five needs earlier requests to fail. Payload's bug needs database rows that an earlier request wrote, and those rows are in the bundle. For a failure that does need earlier requests, see the Ledgerly run in [RESULTS.md](RESULTS.md). Ledgerly is our own sample app, not a real project.

## What is ours and what is real

- **Umami, RSSHub, aurral:** the real apps at the buggy version, with a small hook for the Bugfork SDK. RSSHub's web page is one we wrote, and it runs from source. aurral runs without its web page.
- **Payload CMS:** the real library, in a small task board we wrote. The board has its own route to move a card, because the SDK drops fields with "key" in the name, and Payload's own request has such fields.
- **OpenPGP.js:** the real library, in a small webhook service we wrote, with a throwaway key.
- **aurral's empty `TZ`:** aurral's own Compose file does not set `TZ`. The empty value comes from the report in the pull request.
- **RSSHub's fix:** the real fix is in Rust, in oxc-parser. We check with an app-side patch from a closed RSSHub pull request.

## Looked at and not chosen

- [PeerTube #6080](https://github.com/Chocobozzz/PeerTube/issues/6080): upload answers 500 when a hardened service hides `/proc`, so the app counts 0 CPUs. Real and shown locally with a small harness. The full app needs Postgres, Redis and ffmpeg, and the size of the machine does not matter.
- [MeshCentral #8561](https://github.com/Ylianst/MeshCentral/issues/8561): the correct answer after the fix is 401, and Bugfork's verify only accepts 2xx and 3xx.
- [Uptime Kuma #5780](https://github.com/louislam/uptime-kuma/issues/5780): the app handles the error itself, so there is no failed request to capture.
- [cron-parser #446](https://github.com/harrisiirak/cron-parser/pull/446): a daily job throws on the day Santiago skips midnight. Shown in the library only. We found no real app where a request leads to it.
- We found no good bug that comes from the number of CPUs alone, and no good leap-day bug that throws in a server.
