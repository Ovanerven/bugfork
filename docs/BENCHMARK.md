# Benchmark: with and without Bugfork

These rules were written and committed before the first run. Every run is listed, also the ones that Bugfork loses.

## Results of the final version

One pair per bug, on 2 January 2027, with Bugfork `fd1d0dc`. **Both sides solved all 20 bugs.** So Bugfork did not fix anything here that plain Claude Code could not fix.

| Bug | Time without | Time with | First working fix without | With | Price without | With | Tokens without | With | Diagnosis, before the clock |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| rsshub | 169 s | 88 s | 46 s | 16 s | $0.60 | $0.53 | 355k | 408k | 79 s |
| aurral | 137 s | 107 s | 61 s | 55 s | $0.87 | $0.87 | 691k | 623k | 20 s |
| next-auth-empty-url | 42 s | 64 s | 35 s | 27 s | $0.29 | $0.50 | 125k | 324k | 7 s |
| luxon-tamil | 177 s | 108 s | 145 s | 61 s | $0.74 | $0.70 | 393k | 497k | 11 s |
| kysely-migrations | 92 s | 51 s | 54 s | 21 s | $0.34 | $0.37 | 193k | 184k | 9 s |
| dd-trace | 57 s | 69 s | 27 s | 31 s | $0.30 | $0.37 | 138k | 201k | 6 s |
| payload | 482 s | 196 s | 410 s | 78 s | $1.11 | $1.14 | 805k | 631k | 18 s |
| powertools-tz | 64 s | 73 s | 35 s | 49 s | $0.31 | $0.44 | 127k | 308k | 4 s |
| hono-headers | 35 s | 59 s | 29 s | 37 s | $0.28 | $0.49 | 102k | 316k | 9 s |
| immich-empty-album | 86 s | 66 s | 72 s | 19 s | $0.48 | $0.45 | 245k | 335k | 10 s |
| web-check | 72 s | 63 s | 57 s | 39 s | $0.40 | $0.41 | 222k | 233k | 6 s |
| node-readline | 48 s | 67 s | 41 s | 45 s | $0.20 | $0.30 | 80k | 194k | 44 s |
| lobehub-timezone | 72 s | 70 s | 39 s | 25 s | $0.26 | $0.38 | 137k | 265k | 4 s |
| node-locale-date | 169 s | 100 s | 43 s | 29 s | $0.30 | $0.42 | 152k | 289k | 4 s |
| openpgp | 114 s | 75 s | 59 s | 43 s | $0.52 | $0.46 | 317k | 233k | 6 s |
| node-fetch | 68 s | 58 s | 55 s | 37 s | $0.33 | $0.35 | 132k | 173k | 4 s |
| node-tls-ipv6 | 86 s | 62 s | 39 s | 31 s | $0.31 | $0.32 | 164k | 236k | 4 s |
| node-buffer-pool | 46 s | 56 s | 33 s | 25 s | $0.19 | $0.29 | 76k | 216k | 4 s |
| hono-duplex | 62 s | 76 s | 49 s | 51 s | $0.39 | $0.48 | 229k | 331k | 7 s |
| umami | 629 s | 689 s | 114 s | 95 s | $1.11 | $1.09 | 743k | 866k | 17 s |
| **Median** | 79 s | 69.5 s | 47.5 s | 37 s | $0.34 | $0.45 | 178k | 298k | 7 s |
| **All 20 together** | 2707 s | 2197 s | 1443 s | 814 s | $9.32 | $10.37 | 5,426k | 6,863k | |

- **The first working fix came sooner with Bugfork in 15 of 20 bugs.** It was later in `dd-trace`, `powertools-tz`, `hono-headers`, `node-readline`, `hono-duplex`.
- **The whole run was shorter with Bugfork in 12 of 20 bugs**, and longer in 8: `next-auth-empty-url`, `dd-trace`, `powertools-tz`, `hono-headers`, `node-readline`, `node-buffer-pool`, `hono-duplex`, `umami`.
- **Bugfork did not save tokens or money.** It cost more in 15 of 20 bugs, and 11% more in total. Reading the saved failure and running the check takes extra turns.
- Bugfork helped most where plain Claude Code needed long. Of the seven bugs that took it more than 100 seconds, six were faster with Bugfork. Most of the easier ones were not much faster, or slower.
- `payload` alone makes up 286 of the 510 seconds of total difference. Look at the single bugs, not only at the totals.
- **One pair per bug proves little about one bug.** The same bug gives other times in another run.
- The diagnosis runs in the background after the error, before the clock starts. Its time is in the last column. The search for other failing values and the other changes took 19 to 121 seconds more.
- In all 20 runs the agent read the saved failure. In two, `node-locale-date` and `node-fetch`, it never used Bugfork's check.

**Void:** one pair of `rsshub`. The harness's sandbox blocked the file of the Bugfork server, so the side with Bugfork had no Bugfork tools. That was our fault. Both sides had solved it, in 135 s without and 166 s "with". We repaired the sandbox, and the harness now proves before every pair that the server starts. No limit was hit, and no command looked up a bug or its fix.

**Umami took more than 10 minutes on both sides**, although the first working fix came after 95 and 114 seconds. The agents chose to run the app's whole test suite and type check, at the same time on both sides, on one Mac. Each of those took one to six minutes, and on both sides the type check ran out of memory and ran again. The Mac was low on disk too. So this pair says little about the time to the final answer.

## The question

Claude Code gets a bug from production. Does Bugfork change how often it fixes the bug, how long that takes, and how many tokens it uses?

## Bugs

The 20 bugs of [BUGS.md](BUGS.md), in the order of [bugs.json](../infra/bench/bugs.json). The order mixes the kinds of bugs, so the first part is already useful. Repeat 1 of every bug comes before repeat 2 of any bug.

## Two sides

| | Without | With |
| --- | --- | --- |
| The app's repository at the buggy version | Yes | Yes |
| The complaint and the error from the production log | Yes | Yes |
| The production versions: Node, Linux, and the database if there is one | Yes | Yes |
| The developer's environment, as a Docker image | Yes | Yes |
| Docker, and the npm registry up to the day the issue was filed | Yes | Yes |
| The Bugfork tools, with one saved failure per bug | No | Yes |

An optional third side, **record**, gets everything that "without" gets, plus the redacted record as a text file. It has no machine to run it in. It shows what the record alone is worth, and so what the virtual machine adds.

### What "without" knows about production

This decides the result more than anything else, so we chose it in favour of "without":

- **It gets** what people normally write in a bug report: the complaint, the error with its stack from the server's own log, and the versions.
- **It does not get** what nobody knew when the bug was reported: settings that differ on the server, the variant of the database image, the size of the machine, the stored rows, earlier requests, and headers that a proxy added. The prompt does not say that one of these may matter.

For about half of the bugs the cause is the Node version, and the prompt gives that version. We expect a small difference there, or none.

The prompt is the same on both sides and does not mention Bugfork: [prompt.txt](../infra/bench/prompt.txt), [rules.txt](../infra/bench/rules.txt) and the [logs](../infra/bench/logs). The complaint says what the user sees. It does not name a cause.

## Setup

- Claude Code with `claude-opus-5-6`, effort `high`. No web tools, no subagents, no memory and no personal settings.
- Both sides of a pair start at the same moment on the same Mac, after both are ready. Only one pair runs at a time.
- Each side has its own folder and its own new Docker, with only the developer's image in it. A sandbox blocks this repository, notes, keys and the other side. The network is limited to Claude's API and the npm registry. Containers do have the internet, so we search every command for lookups.
- Each pair gets a new capsule, made again from the same saved failure before the clock starts. So no side can find an earlier fork or fix in it. The host has no room for all 20 capsules at once.

## Limits

20 minutes or $3 at API prices, whichever comes first. A run that hits a limit is not void. Its fix is judged as it was at that moment.

## Solved

One judge for every side. It takes a new fork of the production failure, applies the agent's whole change, and runs Bugfork's verify: restart the app, seed the captured rows, and send the requests again. The bug is **solved** when:

1. the request answers 2xx or 3xx without the original error, and
2. the answer has the right content (`expect` in [bugs.json](../infra/bench/bugs.json)), so hiding the error does not count.

Before a bug is used, the judge has to refuse the unchanged app and accept the known fix.

## What we measure

- **Seconds:** from the start to the final answer.
- **Seconds to first pass:** until a working fix first existed in the folder, or passed verify in the fork. The judge tries every earlier state of the folder, on both sides. An agent without Bugfork does not know at that moment that its fix works.
- **Tokens:** input, output and cached (reads and writes) of all models in the run. These three do not overlap.
- **Price** at API prices, as Claude Code reports it, and **turns**.

## Repeats and void runs

The plan was 3 repeats per bug and side. For the final version there was time for one pair per bug, which we chose over repeats of fewer bugs.

A pair is void only when:

- Claude's API or the subscription limit stopped a run,
- the Mac, Docker, the host or the connection failed, or
- a command looked up this bug or its fix.

The runs share a Claude subscription with other work. Before each pair the harness looks at the five-hour limit, and from 72% it waits for the next one. On 2 January 2027, until 12:00, that was 85%.

A void pair is listed with its reason and run again. A bad result is never a reason.

If a mistake in the harness changes the rules, the results so far are thrown away, kept as void, and all bugs start again.

The **pilot** is repeat 0. It tests the harness and the price, and is not part of the result. Its first two bugs showed that both sides could use the Mac's `/tmp`, so they could have read each other's files. They did not, and `/tmp` is now closed.

## Pilot

One run per side on 1 January 2027, to test the harness. One run proves nothing: another run gives other numbers.

| Bug | Side | Solved | Time | First pass | All tokens | Output | Price | Turns |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| dd-trace | Without | Yes | 56 s | 29 s | 116k | 3.0k | $0.23 | 7 |
| dd-trace | With | Yes | 58 s | 41 s | 113k | 3.7k | $0.24 | 8 |
| aurral | Without | Yes | 90 s | 55 s | 348k | 8.9k | $0.58 | 15 |
| aurral | With | Yes | 59 s | 33 s | 280k | 6.2k | $0.46 | 18 |
| payload | Without | Yes | 226 s | 185 s | 834k | 17.6k | $1.23 | 23 |
| payload | With | Yes | 189 s | 123 s | 1,056k | 21.8k | $1.44 | 33 |

Both sides solved all three bugs. In `dd-trace` the error points at the line with the bug, and the side with Bugfork looked at the saved failure but did not need it. In `payload` both sides built their own database as an extra test, and the closed `/tmp` broke a command on both sides, which cost each of them a little time. That is fixed. Raw data: [pilot.json](../infra/bench/pilot.json) and [runs](../infra/bench/runs).

## Limits of this benchmark

- The model may have seen the real fixes in training. This helps both sides.
- Many bugs sit in a small service that we wrote around the real library. Finding the right file is easier than in a large app.
- We chose 17 of the 20 bugs because the environment causes them. That is what Bugfork is for, and it says nothing about ordinary bugs.
- A fork has no network, so an app whose build needs the internet may not build in it. Umami's build needs a font from Google, and the copy in the image expires after 24 hours. We [built the image again](../infra/bench/umami.Dockerfile) before its first run. Without that, Bugfork cannot check any fix for Umami.
- For `rsshub`, Bugfork also compares with a developer's machine of 8 GB. The host had no room for that second machine. The diagnosis can still give a fork 8 GB for a moment.
- The saved failure and its diagnosis already exist when the clock starts. Bugfork makes them in the background after an error. Each run file of "with" says how long every step took (`capsule.ms`).
- In the first two versions the app's code and image held Bugfork's hook and its replay tools, and both sides could read them. Since the final version both sides get a cleaned copy. Production in the judge and in Bugfork's forks still has the hook, because that is how a real app would run. A fix is merged into it automatically.
- The judge is Bugfork's own verify, with the extra look at the answer.
- One model, one agent, one computer.

## Changed in Bugfork before the benchmark

An earlier run showed that `npx` waits more than a minute in a fork, because a fork has no network. Now npm says so within about a second, and `capsule_fork` and `capsule_exec` tell the agent that there is no network. `capsule_show` no longer lists the forks and checks of other sessions. All of this holds for every bug.

## Run it

[infra/bench/bench.mjs](../infra/bench/bench.mjs) explains its commands. `check` and `isolation` test the harness without a model. `results.json` is made from the files in `infra/bench/runs`, never by hand.

## Three versions of Bugfork

We tested three versions, and we never mix their results.

1. **Without diagnosis** (`6318583`): seven pairs, then we stopped. [Results](../infra/bench/results-6318583.json), [runs](../infra/bench/runs-6318583).
2. **With diagnosis** (`592431e`): nine pairs of eight bugs, then we stopped. [Results](../infra/bench/results-592431e.json), [runs](../infra/bench/runs-592431e). After Bugfork saves a failure, it looks for the cause in forks, without a model. `capsule_show` then gives the line where the failure starts, the values that differ from a working copy, and the one change that made the same request work, if there is one.
3. **Final** (`fd1d0dc`): it also changes each part of the failure on its own, looks for other values that fail in the same way, and its verify compares the answer with the one of a working copy. All bugs started again, with one pair each. [Runs](../infra/bench/runs).

**These are not unseen bugs.** We built the diagnosis while we tried it on these same bugs. Nothing in its code names or checks for one of them, but we know that it works on them because we tried. Bugs that we did not use may give a worse result.

The prompt and the rules are the same for all versions, on both sides.

### New in the final run, for both sides

- **No Bugfork in what an agent gets.** The developer's image, the repository and the error log are cleaned copies. [How we made and checked them](../infra/bench/clean/README.md). A [separate test](../infra/bench/runs-clean-test/README.md) compares plain Claude Code with the original and the cleaned copy.
- **A fresh start, proven before every pair.** The harness checks for both sides: a new clone with one commit, an empty temp folder, a Docker with only `app:dev` and no containers or volumes, no Bugfork in the image, and no access to other runs or to Claude's earlier sessions. For Bugfork it checks that the capsule is new, without forks, patches, verify results or accepted answers. If one check fails, the whole benchmark stops before Claude starts.
- **A pair that the usage limit or a lost connection cut off** is kept as void with its reason and runs again by itself, at most twice. Any other void pair waits for a person.
- Every run records the version of Bugfork, and the harness checks that this Mac and the host both have it.
- The prompt and the rules did not change. In 11 logs some lines changed: lines of our own web server, which is a cleaned copy too, and file names of a new Umami build.

### Notes on the second version

**`rsshub` has two pairs.** In the first one the diagnosis had failed while the capsule was made, so the side with Bugfork ran without it. The harness did not notice. We keep that pair, and ran one extra pair with the diagnosis. We report both. Since then the harness looks before each run whether the diagnosis gives the same kind of answer as in our check. If not, it makes the capsule again, before Claude starts, and writes down why.

## The first runs

Claude Code got the same prompt twice, at the same moment. With Bugfork, it also got the line and the cause:

| Bug | With Bugfork | Without |
| --- | ---: | ---: |
| RSSHub #23332 | 1:17 | 3:51 |
| aurral #3055 | 0:50 | 1:22 |
| Luxon #1675 | 1:46 | 2:02 |
| NextAuth.js #4363 | 0:53 | 0:44 |

**These numbers do not count.** The development image that both sides got also held Bugfork's own code for replaying a failure, and Claude without Bugfork opened it in every run. So we measured all 20 bugs again with images that do not have it: [the results](#results-of-the-final-version). The recording for our video did not use that code.

Both sides fixed every bug. These are single runs, so small differences say little. RSSHub ran twice. The first time the search for the cause failed, and it took 1:18 with Bugfork and 3:38 without: there, having the failing machine made the difference, not knowing the cause. The clock starts after Bugfork has rebuilt the failure and looked for the cause, which took 7 to 54 seconds for these four.

In seven earlier pairs, made before Bugfork could find causes, it was faster on 4, slower on 2 and equal on 1. Both sides fixed all seven.
