# Real bugs that need a certain environment

Open-source bugs that fail in one environment and work in another, with the same code and the same request.

Status words: **local** means failing and working were shown side by side on a laptop or in emulation. **Virtax** means Bugfork rebuilt it from a bundle on a real Virtax host. **Agent** means a coding agent then fixed it in a fork. Anything not listed was not done.

Last update: 31 Dec 2026. This is a shortlist. Integration into Bugfork is in progress.

| # | Bug | In five seconds | Cause | Status |
| --- | --- | --- | --- | --- |
| 1 | [Umami #4739](https://github.com/umami-software/umami/issues/4739) | A customer in Buenos Aires gets empty charts, because the newer Postgres image forgot the old name of their time zone. | Database OS image | Virtax, agent ([results](RESULTS.md)) |
| 2 | [Payload CMS #14867](https://github.com/payloadcms/payload/pull/14867) | Drag an item to the top, drag another: 500. Debian's Postgres sorts `Zz` after `a0`, Alpine's does not. | Database sort order | Local |
| 3 | [RSSHub #23332](https://github.com/DIYgod/RSSHub/issues/23332) | The parser reserves 6 GB to read one line, and a 2 GB server refuses. | RAM | Local, with a small server in an emulated 2 GB VM. A 2 GiB and a 4 GiB Virtax VM refuse the same allocation. |
| 4 | [aurral #3055](https://github.com/lklynet/aurral/pull/3055) | The profile page fails because the server's `TZ` variable is set to nothing. | One empty setting | Local, real app |
| 5 | [OpenPGP.js #1732](https://github.com/openpgpjs/openpgpjs/issues/1732) | A Node security patch, 20.11.0 to 20.11.1, turned off the way this library decrypts. | Runtime patch version | Local, real library in a small server |

## Would a container or a laptop be enough?

| Bug | Honest answer |
| --- | --- |
| Umami | Yes, once you know the right Postgres image. |
| Payload CMS | Yes, once you know that the database image matters. Both images report the same collation, `en_US.utf8`. |
| RSSHub | Not with a container memory limit. The kernel compares the request with the machine's RAM and swap, so a container limited to 256 MB on a 16 GB laptop still works. It needs a machine that is really small. |
| aurral | Yes, once you know the variable is empty and not absent. |
| OpenPGP.js | Yes, once you know the exact Node patch version. |

In four of the five, a container would do after someone has found the cause. Bugfork's part is that the developer does not have to find it first.

None of these needs earlier requests to fail. Payload's bug needs database rows that an earlier request wrote, and those rows are in the bundle.

## Looked at and not chosen

- [PeerTube #6080](https://github.com/Chocobozzz/PeerTube/issues/6080): upload answers 500 when a hardened service hides `/proc`, so the app counts 0 CPUs. Real and shown locally with a small harness. The full app needs Postgres, Redis and ffmpeg, and the size of the machine does not matter.
- [Hono node-server #400](https://github.com/honojs/node-server/issues/400): the second request answers 500, because the first one wrote into a shared headers object. Shown locally. It does need an earlier request, but anyone who reloads the page sees it.
- [cron-parser #446](https://github.com/harrisiirak/cron-parser/pull/446): a daily job throws on the day Santiago skips midnight. Shown in the library only. We found no real app where a request leads to it.
- We found no good bug that comes from the number of CPUs alone, and no good leap-day bug that throws in a server.
