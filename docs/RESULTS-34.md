# The 34 bugs together

The README and the website show all 34 bugs in one table. We made that table after the runs, for the overview. The bugs ran in three groups, each with its own rules from before its runs, and the groups did not do equally well:

| With Bugfork | First working fix | Full run | Cost |
| --- | ---: | ---: | ---: |
| The first 20 | 44% sooner | 19% shorter | 11% more |
| 4 harder ones | 48% sooner | 12% shorter | 9% less |
| 10 harder ones, with Claude Sonnet 5.6 | 21% sooner | 5% longer | 17% more |
| **All 34** | **37% sooner** | **8% shorter** | **7% more** |

- **The first 20:** [rules and all numbers](BENCHMARK.md), and [what is real in each bug](BUGS.md). Claude Opus 5.6, on one Mac, with Bugfork fd1d0dc. We built Bugfork's diagnosis while looking at these bugs.
- **4 harder ones:** [Hard bugs](HARD-BUGS.md). The same model, place and version. Three more bugs on that page also belong to the first 20, and are counted there, once.
- **10 harder ones:** [Runs on boxd](CLOUD-RUNS.md). Claude Sonnet 5.6, each side on its own boxd machine, with Bugfork 944da77.

What to know when you read the table:

- There is one run per bug and side. Another run gives other times, so a small difference on one bug says little.
- We chose the 14 harder bugs because they are the kind Bugfork is made for. They say nothing about bugs in general.
- The totals add up seconds, so bugs that take long count more. By the number of bugs, the first working fix came sooner on 27 of 34.
- Bugfork's own search for the cause runs before the clock starts. On the first 20 it took 23 to 148 seconds per bug.
- After its first working fix Claude keeps testing. On the last ten bugs that took longer with Bugfork, so those full runs were 5% longer.
- With Bugfork the runs cost 7% more, over the 33 bugs with a known price. One bug ran into the time limit on both sides, and then Claude Code reports no price.
- For 8 of the harder bugs we also tested in secret if the fix covers everything with the same cause. 7 did with Bugfork, and 6 without.
- On Medusa #16266, Bugfork's diagnosis pointed to the wrong place, and Claude lost time.
- Many bugs run the real library in a small service that we wrote.
- n8n and LobeHub are source available, not open source. The other projects are open source.
