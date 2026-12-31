# Real bugs that need a certain environment

Open-source bugs that fail in one environment and work in another, with the same code and the same request. Bugfork rebuilt each one from a bundle on a real Virtax host, and got the same fingerprint as the original failure.

Measured 31 Dec 2026. How to run them: [apps/bugs](../apps/bugs/README.md). Raw results: [infra/runs](../infra/runs).

| # | Bug | In five seconds | What has to match | Fixed by a coding agent |
| --- | --- | --- | --- | --- |
| 1 | [Umami #4739](https://github.com/umami-software/umami/issues/4739) | A visitor in Buenos Aires gets empty charts, because the newer Postgres image dropped the old name of their time zone. | Database image | Yes |
| 2 | [RSSHub #23332](https://github.com/DIYgod/RSSHub/issues/23332) | The parser reserves 6 GB to read one line, and a 2 GB server refuses. | Machine size | Yes |
| 3 | [Payload CMS #14867](https://github.com/payloadcms/payload/pull/14867) | Drag one card to the top, then drag another: error 500. The production database sorts `Zz` after `a0`, the developer's does not. | Database sort order | Yes |
| 4 | [OpenPGP.js #1732](https://github.com/openpgpjs/openpgpjs/issues/1732) | A Node security patch, 20.11.0 to 20.11.1, turned off the way this library decrypts. | Runtime patch version | Yes |
| 5 | [aurral #3055](https://github.com/lklynet/aurral/pull/3055) | Your profile page fails because the server's `TZ` variable is set to nothing. | One empty setting | Yes |

This is also the order we suggest for the README and the video. Umami has the clearest user and the longest record. RSSHub is the one that a container limit does not show.

## What was checked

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

None of the five needs earlier requests to fail. Payload's bug needs database rows that an earlier request wrote, and those rows are in the bundle. For a failure that does need earlier requests, see the Ledgerly run in [RESULTS.md](RESULTS.md). Ledgerly is our own sample app, not a real project.

## What is ours and what is real

- **Umami, RSSHub, aurral:** the real apps at the buggy version, with a small hook for the Bugfork SDK. RSSHub's web page is one we wrote, and it runs from source. aurral runs without its web page.
- **Payload CMS:** the real library, in a small task board we wrote. The board has its own route to move a card, because the SDK drops fields with "key" in the name, and Payload's own request has such fields.
- **OpenPGP.js:** the real library, in a small webhook service we wrote, with a throwaway key.
- **aurral's empty `TZ`:** aurral's own Compose file does not set `TZ`. The empty value comes from the report in the pull request.
- **RSSHub's fix:** the real fix is in Rust, in oxc-parser. We check with an app-side patch from a closed RSSHub pull request.

## Looked at and not chosen

- [PeerTube #6080](https://github.com/Chocobozzz/PeerTube/issues/6080): upload answers 500 when a hardened service hides `/proc`, so the app counts 0 CPUs. Real and shown locally with a small harness. The full app needs Postgres, Redis and ffmpeg, and the size of the machine does not matter.
- [Hono node-server #400](https://github.com/honojs/node-server/issues/400): the second request answers 500, because the first one wrote into a shared headers object. Shown locally. It does need an earlier request, but anyone who reloads the page sees it.
- [cron-parser #446](https://github.com/harrisiirak/cron-parser/pull/446): a daily job throws on the day Santiago skips midnight. Shown in the library only. We found no real app where a request leads to it.
- We found no good bug that comes from the number of CPUs alone, and no good leap-day bug that throws in a server.
