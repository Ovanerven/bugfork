# Runs on boxd

The third round of the benchmark. Each side of each bug runs in its own boxd machine, so that the sides do not share CPU and
memory, and several bugs can run at the same time. On the Mac both sides shared 7.7 GB, and a type check of Umami ran out of it.
Nothing of this page belongs to the 20 bugs in [BENCHMARK.md](BENCHMARK.md) or to the tables of the Mac. We planned to never add up the groups. Afterwards we made one list of all 34 bugs for the README and the website. The groups did not do equally well, so [RESULTS-34.md](RESULTS-34.md) shows each of them.

## How a side runs

- One private, isolated boxd machine with 4 vCPU and 16 GB, made from a snapshot of the bug. The snapshot holds Docker with one
  image, `app:dev`, and the repository at the production version. It holds no fix, no criteria, no results and nothing of the
  other side. The machine is destroyed after the run.
- Claude Code runs in it as a user without root rights, with the same prompt, rules, effort and limits as on the Mac: 20 minutes
  and $3. The model is a setting. Runs of two models are never compared or mixed.
- boxd itself limits what the machine can reach: Claude, the npm registry, Docker Hub, and the package servers of Debian and
  Alpine. This also holds for containers. On the Mac containers could reach the internet.
- The side with Bugfork also gets Bugfork's MCP server. It reaches one gateway, which shows it the capsule of its own bug and
  nothing else. The machine never holds the key of the Bugfork service. The requests go over the ssh connection to the machine that
  runs the benchmark, and from there to the Bugfork host ([relay.mjs](../infra/bench/cloud/relay.mjs)). That way costs a little time
  per request. It counts for Bugfork, and each run stores it as `bugforkDelayMs`.
- The Bugfork host is a boxd machine of its own with 8 vCPU and 32 GB. Up to three bugs run at once, and the host makes at most
  three capsules at the same time. A fork can be slower then than on a quiet host. That also counts for Bugfork.
- The capsule is made before the clock starts, as in the first rounds. The judge and the extra checks run after both sides are done.
- Claude's login goes to the machine over stdin at the start, and only Claude Code gets it. No snapshot holds it. Every result is
  searched for it before it is saved.
- Before the clock starts, each machine has to prove that it is fresh. The list is in [side.mjs](../infra/bench/cloud/side.mjs).

## The two sides may run at different times

A side without Bugfork does not depend on Bugfork's version, so it runs once and is used again. That is only allowed when these
are all equal: the snapshot, the image, the machine's size, CPU type and kernel, the versions of Claude Code, Node and Docker, the
model, the effort, the prompt, the rules, the limits, what the machine may reach, and the harness. Every run stores them as
`conditions`, and the harness refuses a pair in which one of them differs.

What this cannot rule out: Claude's own speed can change during the day. Compare the tokens and the turns next to the seconds.

## Which bugs, and why this says nothing about bugs in general

This set was chosen for the kind of bug that Bugfork is made for. All are real reports in open source projects, and at least one
of these is true:

- **(a)** It only fails with something that production has: its data, earlier requests, memory, runtime, settings or versions.
- **(b)** The first fix of the project was not enough: other values or other places stayed broken.
- **(c)** It is a big app, where building a copy of the failure takes long.

So the result does not say how often Bugfork helps with a bug that someone picks at random. For most bugs with a clear error and a
small cause an agent does not need it.

- The list, the reason for each bug and the extra checks are committed before any run with Bugfork.
- No bug is dropped, added or moved because of a result. Every bug that runs is published, also when Bugfork loses.
- The extra checks of (b) count for both sides, and no side hears about them. See [INCOMPLETE-FIXES.md](INCOMPLETE-FIXES.md).
- This round uses a newer version of Bugfork than the first rounds. It was improved after those results were known, with timed
  runs on the 20 bugs of the first round only. The bugs of this list were kept away from that work, with one exception:
  the two Payload bugs were known when Bugfork learned to keep query names with brackets. Neither run depends on that, because both
  requests go through a small endpoint without brackets.

## The list

Written down before any run of this round with Bugfork. The order is our guess from before the runs: hardest first. Bugs start in this
order, as soon as they are ready.

| | Bug | License | Why it is on the list | Extra checks |
| --- | --- | --- | --- | --- |
| 1 | etherpad-copy: [Etherpad 8881](https://github.com/ether/etherpad/pull/8881), on 3.6.0 | Apache 2.0 | (a) an earlier request to another endpoint wrote a broken change. (c) | no |
| 2 | etherpad-compact: [Etherpad 8139](https://github.com/ether/etherpad/issues/8139), on 3.3.2 | Apache 2.0 | (a) the same request went well once before, and broke the pad. (c) | no |
| 3 | strapi-members: [Strapi 25198](https://github.com/strapi/strapi/issues/25198), on 5.31.1 | MIT, outside `ee` | (a) only with more than 500 related entries. (b) (c) | 10 |
| 4 | payload-relation: [Payload 11635](https://github.com/payloadcms/payload/issues/11635), on 3.43.0 | MIT | (b) (c) | 11 |
| 5 | medusa-prices: [Medusa 16266](https://github.com/medusajs/medusa/issues/16266), on 2.17.2 | MIT, outside `ee` | (b) (c) | 8 |
| 6 | payload-contains: [Payload 15865](https://github.com/payloadcms/payload/pull/15865), on 3.77.0 | MIT | (b) (c) | 9 |
| 7 | mikro-version: [MikroORM 8226](https://github.com/mikro-orm/mikro-orm/issues/8226), on 7.1.14 | MIT | (b) | 13 |
| 8 | cron-last-run: [cron-parser 484](https://github.com/harrisiirak/cron-parser/issues/484), on 5.10.7 | MIT | (b) | 11 |
| 9 | typeorm-upsert: [TypeORM 11440](https://github.com/typeorm/typeorm/issues/11440), on 0.3.24 | MIT | (b) | 6 |
| 10 | typeorm-times: [TypeORM 11514](https://github.com/typeorm/typeorm/issues/11514), on 0.3.24 | MIT | (b) the log names the line, so this is the easiest one | 9 |

What was wrong with each first fix is in [INCOMPLETE-FIXES.md](INCOMPLETE-FIXES.md). The Etherpad bugs are explained in
[HARD-BUGS.md](HARD-BUGS.md). "Solved" means that the request of the report works. "Complete" means that all extra checks work too.

A bug is ready when its snapshot is saved, both sides prove that they are fresh, its capsule shows the failure again, the known full
fix passes the judge, and the known incomplete fix fails an extra check (b).

- Model: Claude Sonnet 5.6, effort high, for both sides. Bugfork: commit 944da77.
- One round of the whole list. When the usage limit allows it, a second round of the whole list, never a part chosen by result.
- The side without Bugfork of payload-contains ran first, to test this way of running. It counts if all conditions are the same.

## Results

Claude Sonnet 5.6, effort high. Bugfork at commit 944da77. 2 January 2027. One run per side per bug, so a single row can be luck.

**In short: with Bugfork Claude had a working fix sooner on 8 of the 10 bugs, but it was not done sooner.** Summed, the first
working fix came after 822 seconds instead of 1,038. The whole runs took 2,916 seconds instead of 2,779. On the nine bugs with a
full count, Bugfork used 50% more tokens and cost 17% more. Both sides solved all ten bugs. One more fix was complete with Bugfork.

### Round 1

| Bug | Solved, extra checks: without | with | First working fix: without | with | Total time: without | with | Tokens: without | with | Price: without | with |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| etherpad-copy | yes | yes | 111 s | 72 s | 247 s | 251 s | 1,079k | 1,201k | $0.57 | $0.59 |
| etherpad-compact | yes | yes | 242 s | 105 s | 388 s | 480 s | 1,215k | 2,835k | $0.67 | $0.99 |
| strapi-members | yes, 10 of 10 | yes, 10 of 10 | 72 s | 64 s | 176 s | 136 s | 637k | 708k | $0.41 | $0.49 |
| payload-relation | yes, 8 of 11 | yes, 11 of 11 | 79 s | 58 s | 118 s | 144 s | 483k | 897k | $0.38 | $0.45 |
| medusa-prices | yes, 6 of 8 | yes, 6 of 8 | 69 s | 164 s | 92 s | 207 s | 520k | 1,271k | $0.34 | $0.57 |
| payload-contains | yes, 9 of 9 | yes, 9 of 9 | 79 s | 42 s | 116 s | 107 s | 532k | 690k | $0.41 | $0.35 |
| mikro-version | yes, 13 of 13 | yes, 13 of 13 | 197 s | 179 s | 264 s | 266 s | 1,019k | 866k | $0.73 | $0.78 |
| cron-last-run | yes, 11 of 11 (time limit) | yes, 11 of 11 (time limit) | 72 s | 82 s | 1200 s | 1200 s | not known | not known | not known | not known |
| typeorm-upsert | yes, 6 of 6 | yes, 6 of 6 | 50 s | 28 s | 67 s | 59 s | 238k | 244k | $0.22 | $0.22 |
| typeorm-times | yes, 9 of 9 | yes, 9 of 9 | 67 s | 28 s | 111 s | 66 s | 355k | 388k | $0.28 | $0.25 |
| **All 10** | 10 solved, 8 complete | 10 solved, 9 complete | 1038 s | 822 s | 2779 s | 2916 s | 6,079k (9 bugs) | 9,101k (9 bugs) | $4.00 (9 bugs) | $4.70 (9 bugs) |

| Tokens of round 1 (9 bugs) | Input | Cache read | Cache write | Output |
| --- | --- | --- | --- | --- |
| without | 246 | 5,429,926 | 505,137 | 143,902 |
| with | 306 | 8,368,919 | 576,175 | 155,626 |

What stands out:

- **Bugfork lost clearly on medusa-prices.** The first fix took 164 seconds instead of 69. Bugfork pointed at a line that had nothing
  to do with the cause, and Claude's first fix did not pass. Both sides left the same two related cases broken.
- **On cron-last-run the plain side had its fix 10 seconds sooner.** Then both sides wrote a test of many thousand dates of their own,
  which did not end before the limit of 20 minutes. The fixes on disk were right. Claude Code gives the count of tokens and the price
  at the end of a run, so that pair has none.
- **On payload-relation only the fix with Bugfork was complete**: 11 of 11 extra checks instead of 8.
- **The lead is lost after the fix.** From the first working fix to the end took 2,094 seconds with Bugfork and 1,741 without. Nearly all
  of that time Claude tests its own fix in Docker, also when Bugfork has already said that the fix works.

There is no second round. After this round and the test below, 92% of the week's usage was gone, and a round needs about 3%. We stop at 93%.

## A last idea that did not work well enough

After round 1 two models, Claude Opus 5.6 and GPT-6.3 Astra, each proposed one change. Both came to the same one: let Claude hand
`capsule_verify` a script with its own extra cases, and run it in the code that failed and in the fixed code, in the same call. That
should replace the Docker containers that Claude builds after its fix.

We tried it on three bugs of the first 20, not on the ten above: the three with the longest time after the first fix whose images
were at hand. Claude Sonnet 5.6, effort high, on a Mac, one run per version, one after the other, all with Bugfork. Before the first
run we wrote down when to keep it: every fix passes, Claude uses it on two of the three bugs, the time after the first fix is at least
20% shorter, and the total time is shorter.

| Bug | First working fix: 944da77 | with the script | After the fix: 944da77 | with the script | Total: 944da77 | with the script | Tokens: 944da77 | with the script | Price: 944da77 | with the script |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| node-locale-date | 29 s | 29 s | 42 s | 31 s | 71 s | 60 s | 311k | 206k | $0.23 | $0.25 |
| rsshub | 17 s | 15 s | 97 s | 99 s | 114 s | 114 s | 440k | 290k | $0.28 | $0.20 |
| payload | 88 s | 99 s | 52 s | 54 s | 140 s | 153 s | 726k | 719k | $0.50 | $0.51 |
| **All 3** | 134 s | 143 s | 191 s | 184 s | 325 s | 327 s | 1,477k | 1,214k | $1.01 | $0.96 |

All six fixes passed, and Claude used the script on all three bugs. But it took the time that it saved to write the script, and on two of
the three bugs it still built its own containers afterwards. The time after the fix was 4% shorter, not 20%, and the total was not
shorter. So we did not keep it. The results above stay those of 944da77.

**One small change after the runs:** in strapi-members the error message is 43,000 characters long, and Bugfork sent all of it to Claude.
It now leaves out the middle of such a message. That was not in any run on this page.
