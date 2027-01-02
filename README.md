<h1 align="center">
  <img src="assets/banner.png" alt="Bugfork. You can't reproduce it. You don't have to." width="100%">
</h1>

<p align="center">
  Bugfork rebuilds the server where a production bug happened,<br>
  in a <a href="https://virtax.dev">Virtax</a> VM that your coding agent can fork.
</p>

<p align="center"><a href="https://ovanerven.github.io/bugfork/"><b>See the real bugs and the results</b></a></p>

## How it works

1. **Save.** The SDK sits next to your error tracking, like Sentry. When a request fails, it sends a small record with private data redacted: the request, the rows you choose, the commit, and the server's versions and size. It never takes a snapshot of production.
2. **Rebuild.** Bugfork starts a matching VM without internet access and replays the request until the same error comes back.
3. **Search.** It replays the request in forks and changes one thing each time. If the error goes away, that part matters. If it stays, that is where else it happens.
4. **Fix.** Only now does AI come in: your agent gets its own fork of the failing machine, with what Bugfork found. The fix has to pass the request that failed.

## Forking a machine in the middle of a request

[RSSHub #23332](https://github.com/DIYgod/RSSHub/issues/23332) is a feed that fails on a small server and works on a laptop. Bugfork pauses the request on the line that fails, which asks for 6 GB of memory. Virtax saves the whole machine in 0.67 s, and Bugfork forks it twice:

<div align="center">

| Copy | What changes | The same request ends in | Fork |
| --- | --- | --- | ---: |
| 1 | Nothing | **503**, the same error | 0.36 s |
| 2 | Memory, from 2 GB to 8 GB | **200** | 0.42 s |

</div>

A container restart would start the request again. A Virtax fork keeps its memory, its open connections and the waiting client, and it can get more memory while it runs.

## Tested on 34 real bugs

They come from the public issue trackers of projects such as Node.js, Payload, Immich, Strapi and Etherpad. Bugfork rebuilt all 34 with the same error.

Claude Code got the same prompt twice, once with Bugfork and once without. It fixed every bug both times. **With Bugfork, the first working fix came sooner on 27 of 34.**

<div align="center">

| With Bugfork | First working fix | Whole run | Cost |
| --- | ---: | ---: | ---: |
| The first 20 | 44% sooner | 19% shorter | 11% more |
| 4 harder ones | 48% sooner | 12% shorter | 9% less |
| 10 harder ones, with Claude Sonnet 5.6 | 21% sooner | 5% longer | 17% more |
| **All 34** | **37% sooner** | **8% shorter** | **7% more** |

</div>

<details>
<summary><b>The first working fix for every bug</b></summary>

<div align="center">

| Bug | Without Bugfork | With Bugfork | Difference |
| --- | ---: | ---: | ---: |
| [Payload CMS #14867](https://github.com/payloadcms/payload/pull/14867) | 6:50 | **1:18** | 81% sooner |
| [n8n #39215](https://github.com/n8n-io/n8n/issues/39215) | 3:56 | **1:02** | 74% sooner |
| [Immich #15686](https://github.com/immich-app/immich/issues/15686) | 1:12 | **0:19** | 74% sooner |
| [RSSHub #23332](https://github.com/DIYgod/RSSHub/issues/23332) | 0:46 | **0:16** | 65% sooner |
| [Kysely #843](https://github.com/kysely-org/kysely/issues/843) | 0:54 | **0:21** | 61% sooner |
| [TypeORM #11514](https://github.com/typeorm/typeorm/issues/11514)\* | 1:07 | **0:28** | 58% sooner |
| [Luxon #1675](https://github.com/moment/luxon/issues/1675) | 2:25 | **1:01** | 58% sooner |
| [Etherpad #8139](https://github.com/ether/etherpad/issues/8139)\* | 4:02 | **1:45** | 57% sooner |
| [Payload #15865](https://github.com/payloadcms/payload/pull/15865)\* | 1:19 | **0:42** | 47% sooner |
| [TypeORM #11440](https://github.com/typeorm/typeorm/issues/11440)\* | 0:50 | **0:28** | 44% sooner |
| [LobeHub #7518](https://github.com/lobehub/lobehub/issues/7518) | 0:39 | **0:25** | 36% sooner |
| [Etherpad #8777](https://github.com/ether/etherpad/pull/8777) | 2:28 | **1:36** | 35% sooner |
| [Etherpad #8881](https://github.com/ether/etherpad/pull/8881)\* | 1:51 | **1:12** | 35% sooner |
| [node-fetch #1735](https://github.com/node-fetch/node-fetch/issues/1735) | 0:55 | **0:37** | 33% sooner |
| [Node.js #45171](https://github.com/nodejs/node/issues/45171) | 0:43 | **0:29** | 33% sooner |
| [Web-Check #157](https://github.com/Lissy93/web-check/issues/157) | 0:57 | **0:39** | 32% sooner |
| [OpenPGP.js #1732](https://github.com/openpgpjs/openpgpjs/issues/1732) | 0:59 | **0:43** | 27% sooner |
| [Payload #11635](https://github.com/payloadcms/payload/issues/11635)\* | 1:19 | **0:58** | 27% sooner |
| [Ghost #22597](https://github.com/TryGhost/Ghost/issues/22597) | 1:55 | **1:25** | 26% sooner |
| [Node.js #65601](https://github.com/nodejs/node/issues/65601) | 0:33 | **0:25** | 24% sooner |
| [Ghost #28222](https://github.com/TryGhost/Ghost/issues/28222) | 1:16 | **0:58** | 24% sooner |
| [NextAuth.js #4363](https://github.com/nextauthjs/next-auth/issues/4363) | 0:35 | **0:27** | 23% sooner |
| [Node.js #64144](https://github.com/nodejs/node/issues/64144) | 0:39 | **0:31** | 21% sooner |
| [Umami #4739](https://github.com/umami-software/umami/issues/4739) | 1:54 | **1:35** | 17% sooner |
| [Strapi #25198](https://github.com/strapi/strapi/issues/25198)\* | 1:12 | **1:04** | 11% sooner |
| [aurral #3055](https://github.com/lklynet/aurral/pull/3055) | 1:01 | **0:55** | 10% sooner |
| [MikroORM #8226](https://github.com/mikro-orm/mikro-orm/issues/8226)\* | 3:17 | **2:59** | 9% sooner |
| [Hono node-server #408](https://github.com/honojs/node-server/issues/408) | **0:49** | 0:51 | 4% later |
| [Node.js #60507](https://github.com/nodejs/node/issues/60507) | **0:41** | 0:45 | 10% later |
| [cron-parser #484](https://github.com/harrisiirak/cron-parser/issues/484)\* | **1:12** | 1:22 | 14% later |
| [Datadog dd-trace #2484](https://github.com/DataDog/dd-trace-js/issues/2484) | **0:27** | 0:31 | 15% later |
| [Hono node-server #400](https://github.com/honojs/node-server/issues/400) | **0:29** | 0:37 | 28% later |
| [Powertools for AWS Lambda #2851](https://github.com/aws-powertools/powertools-lambda-typescript/issues/2851) | **0:35** | 0:49 | 40% later |
| [Medusa #16266](https://github.com/medusajs/medusa/issues/16266)\* | **1:09** | 2:44 | 138% later |
| **All 34** | 50:56 | **32:17** | **37% sooner** |

</div>

\* With Claude Sonnet 5.6, on boxd machines. The others ran with Claude Opus 5.6, on a Mac.

</details>

- **Where it helps most:** on bugs that take Claude long. On one Payload bug, the first working fix came after 1:18 instead of 6:50. On easy bugs there is little to win.
- **Where it does not:** Claude keeps testing after its first working fix, so on the last ten bugs the whole run took longer. On Medusa, Bugfork's diagnosis pointed to the wrong place and Claude lost time.
- **Complete fixes:** for 8 of the harder bugs we also tested in secret if the fix covers everything with the same cause. 7 did with Bugfork, and 6 without.
- **Who else is affected:** in one bug, a single user reported a broken time zone. Bugfork tried all 438 in 33 s and found 17 that fail. The project's first fix left 8 of them broken, and its second fix was for exactly those.

These are single runs, and Bugfork's own search is not in the times, because it runs before the clock starts. We built the diagnosis while looking at the first 20 bugs, and chose the 14 harder ones because they are the kind Bugfork is made for. Many bugs run the real library in a small service that we wrote.

[See every bug and replay the first 20](https://ovanerven.github.io/bugfork/), or read the rules and all numbers: [the first 20](docs/BENCHMARK.md), [what is real in each](docs/BUGS.md), [the 4 harder ones](docs/HARD-BUGS.md) and [the last 10](docs/CLOUD-RUNS.md).

## Try it

With Node.js 22.12 or later:

```sh
npm install && npm run demo
```

Open <http://127.0.0.1:4310>. This demo **simulates** the VM and its timings. To run a real bug, [set up a Virtax host](infra/bootstrap-host.md) and then:

```sh
docker build -f apps/bugs/shared/Dockerfile -t bugfork-replay .
apps/bugs/rsshub/build.sh
npx tsx infra/live-bug.ts rsshub 1 --keep
```

To use it in your own app, see [the SDK, the adapters and Claude Code](docs/INTEGRATIONS.md).

## Limits

- It rebuilds the server, not the user's device or your whole database. Replies from outside services are not recorded.
- The SDK and the diagnosis are for Node apps. The diagnosis is a starting point: it does not prove the cause of every bug, and sometimes points to the wrong place.
- Redaction is not a guarantee. Read [docs/SAFETY.md](docs/SAFETY.md) before you send real data.

More: [how the search and the checks work](docs/HOW-IT-WORKS.md), [the service](packages/service/README.md).

## New in this hackathon

All Bugfork code here was written for the Virtax Holiday Hackathon, from 30 December 2026. The projects with the bugs, their fixes and Virtax are the work of others.
