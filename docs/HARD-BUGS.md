# Hard bugs: with and without Bugfork

These rules were written and committed before the first run. They add to [BENCHMARK.md](BENCHMARK.md). Model, limits, isolation, judge and reasons for a void run are the same.

**Changed on 2 January 2027, before the first run with the final version of Bugfork:** the parts marked with (2 Jan). One bug had run before that, with an older version: see [runs-hard-first](../infra/bench/runs-hard-first/README.md).

**We chose these bugs because we expect them to be hard without Bugfork.** So they say nothing about ordinary bugs, and their numbers are not in the tables of the 20 bugs. Afterwards we made one list of all 34 bugs for the README and the website. The groups did not do equally well, so [RESULTS-34.md](RESULTS-34.md) shows each of them. Every bug we run is listed, also the ones that Bugfork loses.

## What makes a bug count as hard

It meets at least two of these, and we write down which ones before the run:

1. The log says nothing, or its error is vague or points to another place.
2. The cause is not in the code: it is in stored rows, an earlier request, a header or the machine.
3. Maintainers could not reproduce it, or asked the reporter for more information before they could.

The request has to fail again in a fork, and the judge has to refuse the unchanged app and accept a known fix.

## Three sides

| | Without | Record | With |
| --- | --- | --- | --- |
| Code, git history, complaint, server log, production versions, Docker and the developer's image | Yes | Yes | Yes |
| The redacted record of the failure as a file: stack, request, headers, settings, machine size, earlier requests and the recorded rows | No | Yes | Yes |
| A copy of production where the bug happens | No | No | Yes |

(2 Jan) All sides get the cleaned repository and image, and each run starts from nothing, like in the benchmark of 20. The record leaves out the capsule's id, its signature and the names of Bugfork's own parts. It does not hold what Bugfork found out itself: no diagnosis and no list of other failing values.

**Without** is a team that only has logs. **Record** is a team with better error reports than most: it holds at least what a tool like Sentry shows. A claim about a developer with good monitoring has to use **record**, not **without**.

## Runs

The three sides start at the same moment. The first run of a bug is repeat 9, so that it cannot be confused with the benchmark. ~~A bug that goes in the film gets at least two more runs, and we publish all of them.~~

(2 Jan) The judge runs the full verify check on a new copy of production for every side: restart with the patch, all recorded requests again, the failing request three times, and the expected answer. Where Bugfork knows other values that fail in the same way, we also count how many still fail with the patch. That number is listed and does not change whether a run counts as solved.

The runs are in [runs-hard](../infra/bench/runs-hard).

**Changed on 2 January, 11:20, after the first six bugs and before the next run.** We decided to add more bugs, above all for bugs that are hard to fix completely, and only from open source projects:

- **More time.** We first wrote that no new bug starts after 14:00. Now the last one starts at 20:00, and the results are final at 21:00. We had seen the results of the first six when we changed this.
- **No extra runs for now.** We promised two more runs for a bug in the film. We use the time and the usage for other bugs, so every bug here has **one run per side**. The film shows only totals over a whole group. One run says little about one bug.
- **Two sides for the later bugs.** The groups after this one run only "without" and "with", like the 20, to save usage. What "record" showed stays in the results: a good record of the failure already gives much of the win.
- **Four groups, each with its own tables:** the 20 of the benchmark, hard (this page), [incomplete first fix](INCOMPLETE-FIXES.md) and small (none ran).

## Bugs

| Bug | Why we expect it to be hard |
| --- | --- |
| web-check | 1: the server answers 500 and logs nothing. 2: a header from the proxy. |
| openpgp | 1: the error only says "Decryption error". 2: the cause is a security patch in Node. |
| immich-empty-album | 2: one user's rows. The stack does name the line, so this is the weakest of the three. |
| [n8n-executions](https://github.com/n8n-io/n8n/issues/39215) (added 2 Jan, before its run) | 1: the server answers 500 and logs nothing. 2: a tracing setting made the server store an empty object with each execution, and reading it back fails. A fix that only stops storing it looks right, but every older execution still fails. |
| [ghost-empty-post](https://github.com/TryGhost/Ghost/issues/22597) (added 2 Jan, before its run) | 1: the log only says "Minified Lexical error #38", although its stack does name Ghost's own function. 2: an experiment left on in the stored settings, and one post without text. 3: a contributor and the reporter could not reproduce it, and the report was closed. A fix that hides the empty post is counted as wrong: the post has to be on the page. |
| [ghost-history](https://github.com/TryGhost/Ghost/issues/28222) (added 2 Jan, before its run) | 2: one stored event, left there by an earlier reset of all passwords and keys. 3: a member of the Ghost team followed the steps and could not reproduce it, and asked for more information. The log does name the kind of event, but its stack never reaches Ghost's own code. A fix that hides the event is counted as wrong. |
| [etherpad-restore](https://github.com/ether/etherpad/pull/8777) (added 2 Jan, before its run) | 1: the log only has a failed assertion in a check of the whole pad. 2: an earlier request to another endpoint wrote a broken change to the history. The request that fails does nothing wrong, and a fix that skips the check is the easy way out. |
| [etherpad-compact](https://github.com/ether/etherpad/issues/8139) (added 2 Jan, before its run) | 1: the answer says "createHTTPError.InternalError is not a constructor", which is a second bug that hides the first one. 2: the same request went well once before, and that one wrote the broken change. |
| [etherpad-copy](https://github.com/ether/etherpad/pull/8881) (added 2 Jan, before its run, only in [the round on boxd](CLOUD-RUNS.md)) | 1: the log only has a failed comparison of two lists of authors, in a check of the whole pad. 2: the pad was made from a template by another request that went well. The pad that fails and the request that fails do nothing wrong. |

**Licenses.** web-check is MIT, OpenPGP.js is LGPL, Ghost is MIT, Immich is AGPL and Etherpad is Apache 2.0. n8n is **source available, not open source**. Its run was there before we decided to add only open source projects, and we do not drop a bug that has run.

(2 Jan) In the earlier run of web-check, all three sides found the fix within two minutes. So it may not be hard in practice. It stays in the table, because we do not drop a bug for its result.

**How we looked for new bugs (2 Jan).** We searched the public issue lists of Node apps that people host themselves, for a closed or explained bug that ends in an error 500, with a cause in stored data, an earlier request, a setting or the machine. We left out security bugs. For every new bug we reproduce the failure in the real published version first.

n8n handles this error itself, so it never reaches a general error handler. Bugfork's SDK is called by hand in the place where n8n turns the error into an answer. The copies that Claude gets do not have that line.

These all run the real published app. The two Etherpad bugs have different causes in different functions. Etherpad has its API key and the setting for the shortening of pads switched on, which is not the default.

Ghost: the blog runs with `enableDeveloperExperiments`, because version 5.118.1 only reads the old experiment from the settings when that is on. The report does not say how its server was set up, so that part is our choice.

## Results (2 Jan)

All runs with Bugfork `fd1d0dc`, on the Mac. That was the final version until 12:30 on 2 January. Later runs use a newer version and stand in [their own table](CLOUD-RUNS.md). One run per side, no void runs, and all 21 runs solved their bug. Each cell has the time until Claude finished, the time until its first working fix, and the price.

| Bug | Without | Record | With |
| --- | --- | --- | --- |
| web-check | 95 s, 67 s, $0.59 | 50 s, 35 s, $0.27 | 64 s, 37 s, $0.42 |
| openpgp | 76 s, 49 s, $0.33 | 96 s, 57 s, $0.44 | 72 s, 26 s, $0.42 |
| n8n-executions | 308 s, 236 s, $0.99 | 146 s, 85 s, $0.73 | 212 s, 62 s, $1.12 |
| ghost-empty-post | 142 s, 115 s, $1.00 | 179 s, 122 s, $1.06 | 161 s, 85 s, $1.07 |
| immich-empty-album | 140 s, 72 s, $0.64 | 69 s, 58 s, $0.37 | 83 s, 29 s, $0.47 |
| ghost-history | 115 s, 76 s, $0.64 | 92 s, 54 s, $0.71 | 98 s, 58 s, $0.63 |
| etherpad-restore | 1069 s, 148 s, $2.16 | 1008 s, 84 s, $1.35 | 964 s, 96 s, $1.53 |
| **Together** | **1945 s, 763 s, $6.35** | **1640 s, 495 s, $4.92** | **1654 s, 393 s, $5.65** |

- **Every side solved every bug.** So these bugs were not too hard for Claude without Bugfork.
- **Against "without":** Bugfork had a working fix sooner in 7 of 7, in about half the time together. It finished sooner in 6 of 7. The price was 11% lower, nearly all of it from etherpad-restore.
- **Against "record":** Bugfork had a working fix sooner in 4 of 7, but finished sooner in only 3 of 7 and cost 15% more. So a good record of the failure already gives much of the win.
- **Bugfork's diagnosis named the wrong place for the three new bugs:** a library for tokens in n8n, a part for members in the first Ghost bug, and the start of the database library in the second.
- With one run per side, a small difference says nothing.

What the seven runs of a side used together, from the raw result lines:

| | Without | Record | With |
| --- | --- | --- | --- |
| Input, not cached | 144 | 132 | 158 |
| Read from the cache | 3,850,258 | 2,852,712 | 3,673,894 |
| Written to the cache | 481,050 | 396,775 | 435,339 |
| Output | 86,764 | 58,733 | 71,530 |
| **All tokens** | **4,418,216** | **3,308,352** | **4,180,921** |
| Price | $6.35 | $4.92 | $5.65 |

**Over seven bugs Claude used 5% fewer tokens with Bugfork than without, but that comes from one bug.** In the first six it used 16% more. Nearly all of that was reading from the cache, which is cheap.

The numbers are in [results-hard.json](../infra/bench/results-hard.json), made from the raw runs.

## What Bugfork could not rebuild

We count these, so that "every bug was rebuilt" does not sound better than it is.

| Bug | What happened |
| --- | --- |
| [Etherpad 8881](https://github.com/ether/etherpad/pull/8881), copying a pad | Tried, and **not rebuilt**. The cause is in the query value `authorId`. Bugfork's redaction always removes that value, because its name looks like a secret, so the copy of production does not fail. A later version, 944da77, no longer takes the word "author" for a secret, and there the bug is etherpad-copy above. |
| [Uptime Kuma 6294](https://github.com/louislam/uptime-kuma/issues/6294), a graph with a gap | Not caught at all: nothing throws an error. See below. |

Another limit came up with Payload: Bugfork dropped every query name with brackets, such as `where[roles][contains]=driver`, so a failing request in Payload's own filter style could not be rebuilt. Since 944da77 it can, when the policy names that field. Our two Payload bugs in [INCOMPLETE-FIXES.md](INCOMPLETE-FIXES.md) go through a small endpoint of the app instead.

## Looked at and not used

We write these down before any run, with the reason.

| Bug | Why not |
| --- | --- |
| [Uptime Kuma 6294](https://github.com/louislam/uptime-kuma/issues/6294): half of a full day of monitoring disappears from the graph, until a restart | Bugfork cannot catch it. The app answers 200 with a wrong value and throws nothing, and Bugfork's SDK records a failure when an error is thrown. Its verify check also accepts a 200 without that error when it has no working copy to compare with. We would have to add our own check to the app, and that check would point to the cause. The bug itself would suit a saved machine: its cause is only in memory. This is a limit of Bugfork today. |
| Strapi 23135 and 25056 | Strapi is a framework: we would have to write an app of our own around it, and the error message is clear. |
| n8n 41980 | The real fix answers 422, so our check for a working answer does not fit. |
| n8n 31011 | No known fix to test the judge with. |
| Immich 30562 | The cause is a damaged database. The remedy is not a change in the code. |
| Immich 15302 | The stack names the line, and no second criterion holds. |
| HedgeDoc 2623 | The fix is a change of the database. Rows that were cut off stay cut off. |
| HedgeDoc 5351, NocoDB 13490 | The report has too little detail to reproduce. |
| Outline 13564 | The cause is not clear from the report or a fix. |
| [Etherpad 8882](https://github.com/ether/etherpad/issues/8882), 8141 | The first answers 200 with an error in the body. The second needs a database that fails while it writes. |
| n8n 34837 | It happens only in their cloud, and there is no known fix. |
| seerr 1092, Grist 2011, Directus 27424 and 28290 | A rate limit of another service, or nobody could reproduce it, or it is not a bug. |
| [Directus 28440](https://github.com/directus/directus/issues/28440) and [17374](https://github.com/directus/directus/issues/17374) | Built and rebuilt on our side, but never run with Claude. Dropped for their license: Directus is not open source, and from 2 January 12:00 we only add open source projects. |
| HedgeDoc 1852 | It runs on Node 16. Bugfork's SDK needs a newer Node. |
