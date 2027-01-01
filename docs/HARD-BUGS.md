# Hard bugs: with and without Bugfork

These rules were written and committed before the first run. They add to [BENCHMARK.md](BENCHMARK.md). Model, limits, isolation, judge and reasons for a void run are the same.

**We chose these bugs because we expect them to be hard without Bugfork.** So they say nothing about ordinary bugs, and their numbers are never mixed with the benchmark of 20 bugs. Every bug we run is listed, also the ones that Bugfork loses.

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

**Without** is a team that only has logs. **Record** is a team with better error reports than most: it holds at least what a tool like Sentry shows. A claim about a developer with good monitoring has to use **record**, not **without**.

## Runs

The three sides start at the same moment. The first run of a bug is repeat 9, so that it cannot be confused with the benchmark. A bug that goes in the film gets at least two more runs, and we publish all of them.

## Bugs

| Bug | Why we expect it to be hard |
| --- | --- |
| web-check | 1: the server answers 500 and logs nothing. 2: a header from the proxy. |
| openpgp | 1: the error only says "Decryption error". 2: the cause is a security patch in Node. |
| immich-empty-album | 2: one user's rows. The stack does name the line, so this is the weakest of the three. |
