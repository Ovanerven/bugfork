# How often can a maintainer not reproduce a bug?

We counted on GitHub, on 31 December 2026.

**52,008 public issues** carry a label such as "cannot reproduce", "unable to reproduce" or "works for me".

We took all 1,246 of these that were opened on 100 random days between 2022 and November 2026, from 583 repositories. A small model read each one and gave the reason.

| Why the maintainer could not reproduce it | Issues | Share |
| --- | ---: | ---: |
| It depends on the environment: versions, system, database, settings | 420 | 34% |
| It depends on earlier actions, timing or load | 90 | 7% |
| It depends on the user's stored data | 79 | 6% |
| **Together** | **589** | **47%** (± 3) |
| The report has too little information | 227 | 18% |
| Unknown | 216 | 17% |
| Not a bug | 109 | 9% |
| Already fixed in a newer version | 105 | 8% |

In 736 of the 1,246 (59%), nobody found a cause.

## What Bugfork could help with

Bugfork works for Node servers. Most of these issues are about apps, games and browsers, so it does not help there.

- 255 of the 1,246 (20%) are about a server.
- 114 (9%) are about a server and depend on its environment, data or earlier actions.
- 18 (1.4%) are that, in a JavaScript or TypeScript project. For the whole 52,008 that is about 400 to 1,100 issues.

So "cannot reproduce" is common, and the part Bugfork covers today is small. Public issues also miss the bugs that companies keep to themselves.

## Real server bugs to rebuild

We also searched for JavaScript and TypeScript issues that a pull request later fixed, because only those have a known cause. This search is not random. From 858 such issues, 160 are server bugs with a known hidden cause. In 80 of the 160, the first error message gave no clue or pointed at the wrong thing.

The list is in [node-server-bugs.csv](../infra/issues/node-server-bugs.csv). We have rebuilt five real bugs so far: see [BUGS.md](BUGS.md).

## Limits

- The labels come from a model (`claude-haiku-5-5`). A second reader (another Claude model) checked 30 of the 114 server labels and agreed with about 25. Treat the shares as estimates. The ± is for sampling only.
- The reason is taken from the issue text: the report and the last six comments. We did not run these issues.
- The sample counts labelled issues only. Many projects do not use such a label.

Scripts and all labels: [infra/issues](../infra/issues).
