<h1 align="center">
  <img src="assets/banner.png" alt="Bugfork. You can't reproduce it. You don't have to." width="100%">
</h1>

<p align="center">
  Bugfork rebuilds the server where a production bug happened,<br>
  in a <a href="https://virtax.dev">Virtax</a> VM that your coding agent can fork.
</p>

<p align="center"><a href="https://ovanerven.github.io/bugfork/"><b>See the 20 real bugs and the results</b></a></p>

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

## Tested on 20 real bugs

They come from the issue trackers of open-source projects such as Node.js, Payload, Immich and Hono.

- **Reproduced:** all 20, with the same error.
- **Diagnosed:** in 19 we looked for the line where the error first shows up, and found it. For 6, one change to a paused request proved what it depends on.
- **Who else is affected:** one user of [Umami](https://github.com/umami-software/umami/issues/4739) reported a broken time zone. Bugfork tried 438 in 33 s and found 17 that fail. Umami's first fix left 8 of them broken, and a [second fix](https://github.com/umami-software/umami/pull/4748) followed for exactly those.

We built the diagnosis while looking at these bugs, and many run the real library in a small service that we wrote. [What is real in each bug](docs/BUGS.md).

### With and without Bugfork

Claude Code got the same prompt twice, at the same moment. Both sides fixed all 20 bugs.

<div align="center">

| | Without Bugfork | With Bugfork |
| --- | ---: | ---: |
| First working fix, median | 48 s | **37 s** |
| First working fix, all 20 together | 24:03 | **13:34** |
| Sooner on | 5 bugs | **15 bugs** |
| Cost, all 20 together | **$9.32** | $10.37 |

</div>

Bugfork helped most on the bugs that took Claude the longest: on Payload, the first working fix came after 1:18 instead of 6:50. On easy bugs there is little to win. These are single runs, and the search in step 3 is not in the times, because it runs before the clock starts. It took 23 to 148 s per bug.

[See every run](https://ovanerven.github.io/bugfork/) or read [the rules and all numbers](docs/BENCHMARK.md).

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
- The SDK and the diagnosis are for Node apps. The diagnosis does not prove the cause of every bug.
- Redaction is not a guarantee. Read [docs/SAFETY.md](docs/SAFETY.md) before you send real data.

More: [how the search and the checks work](docs/HOW-IT-WORKS.md), [the service](packages/service/README.md).

## New in this hackathon

All Bugfork code here was written for the Virtax Holiday Hackathon, from 30 December 2026. The open-source projects, their fixes and Virtax are the work of others.
