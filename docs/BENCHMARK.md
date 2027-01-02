# Benchmark: with and without Bugfork

**No final results yet.** All 20 bugs are being measured again, see [the first runs](#the-first-runs). These rules were written and committed before the first run. Every run will be listed, also the ones that Bugfork loses.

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

3 repeats per bug and side, so 120 runs. We show the median and the lowest and highest value.

A pair is void only when:

- Claude's API or the subscription limit stopped a run,
- the Mac, Docker, the host or the connection failed, or
- a command looked up this bug or its fix.

The runs share a Claude subscription with other work. Before each pair the harness looks at the five-hour limit, and from 72% it waits for the next one.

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
- The app's code holds the Bugfork hook, with the list of settings that it records. Both sides can read it.
- The judge is Bugfork's own verify, with the extra look at the answer.
- One model, one agent, one computer.

## Changed in Bugfork before the benchmark

An earlier run showed that `npx` waits more than a minute in a fork, because a fork has no network. Now npm says so within about a second, and `capsule_fork` and `capsule_exec` tell the agent that there is no network. `capsule_show` no longer lists the forks and checks of other sessions. All of this holds for every bug.

## Run it

[infra/bench/bench.mjs](../infra/bench/bench.mjs) explains its commands. `check` and `isolation` test the harness without a model. `results.json` is made from the files in `infra/bench/runs`, never by hand.

## Two versions of Bugfork

We tested two versions, and we never mix their results.

1. **Without diagnosis** (`6318583`): seven pairs, then we stopped. [Results](../infra/bench/results-6318583.json), [runs](../infra/bench/runs-6318583).
2. **With diagnosis:** after Bugfork saves a failure, it looks for the cause in forks, without a model. `capsule_show` then gives the line where the failure starts, the values that differ from a working copy, and the one change that made the same request work, if there is one. All bugs start again, with one run per side.

**These are not unseen bugs.** We built the diagnosis while we tried it on these same bugs. Nothing in its code names or checks for one of them, but we know that it works on them because we tried. Bugs that we did not use may give a worse result.

The prompt and the rules are the same as for the first version, on both sides.

**`rsshub` has two pairs.** In the first one the diagnosis had failed while the capsule was made, so the side with Bugfork ran without it. The harness did not notice. We keep that pair, and ran one extra pair with the diagnosis. We report both. Since then the harness looks before each run whether the diagnosis gives the same kind of answer as in our check. If not, it makes the capsule again, before Claude starts, and writes down why.

## The first runs

Claude Code got the same prompt twice, at the same moment. With Bugfork, it also got the line and the cause:

| Bug | With Bugfork | Without |
| --- | ---: | ---: |
| RSSHub #23332 | 1:17 | 3:51 |
| aurral #3055 | 0:50 | 1:22 |
| Luxon #1675 | 1:46 | 2:02 |
| NextAuth.js #4363 | 0:53 | 0:44 |

**These numbers are provisional.** The development image that both sides got also held Bugfork's own code for replaying a failure, and Claude without Bugfork opened it in every run. We are measuring again with images that do not have it. The recording for our video did not use that code.

Both sides fixed every bug. These are single runs, so small differences say little. RSSHub ran twice. The first time the search for the cause failed, and it took 1:18 with Bugfork and 3:38 without: there, having the failing machine made the difference, not knowing the cause. The clock starts after Bugfork has rebuilt the failure and looked for the cause, which took 7 to 54 seconds for these four.

In seven earlier pairs, made before Bugfork could find causes, it was faster on 4, slower on 2 and equal on 1. Both sides fixed all seven.
