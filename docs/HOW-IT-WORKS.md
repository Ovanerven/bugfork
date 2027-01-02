# How Bugfork works

The longer version of the [README](../README.md): how the search works, when a fix counts, and what we measured.

## Pausing a request and letting it finish twice

[RSSHub #23332](https://github.com/DIYgod/RSSHub/issues/23332) is a feed that always fails on a small server and works on a laptop. This is what Bugfork does with it:

| Step | What happened | Time |
| --- | --- | ---: |
| Pause | The feed request stops on `const arrayBuffer = new ArrayBuffer(ARRAY_BUFFER_SIZE)`. The size is 6 GB. | |
| Save | Virtax saves the whole machine while the request waits | 0.67 s |
| Copy 1 | Nothing changes. The request goes on and ends in **503**, the same error | fork in 0.36 s |
| Copy 2 | The machine grows from 2 GB to 8 GB while the request waits. The same request ends in **200** | fork in 0.42 s |

So the memory is the cause, and this line is where it goes wrong. Nobody had to guess. The times are from two runs on 1 January 2027. The complete diagnosis took about a minute for this app, and 4 to 20 s for most others.

When the cause is a value instead of the machine, Bugfork compares the variables on that line with those in a copy that works, such as your development setup. It then changes one of them per fork. In [aurral #3055](https://github.com/lklynet/aurral/pull/3055), `period.timeZone` was `"Etc/Unknown"`. With `"UTC"`, the same paused request worked and gave the same answer as the working copy.

**Why this needs Virtax.** Every try has to start from the same half-finished request: the same memory, open connections and waiting client. A Virtax point keeps all of that, a fork of it starts in a fraction of a second, and a running fork can get more memory. Restarting a container would start the request again.

The idea of isolating a cause by changing program state comes from delta debugging ([Zeller, 2002](https://doi.org/10.1145/587051.587053)). Doing it on a failure from production, in forks of a running machine, is what we added.

## One search, two answers

Bugfork sends the same failing request again in copies of the server, and changes one thing each time: a field of the request, a row, a setting, the CPUs, the memory or a version.

- **The error goes away:** that part matters. It points at the cause.
- **The error stays:** that is where else it happens.

[Luxon #1675](https://github.com/moment/luxon/issues/1675), a date that could not be read in Tamil, shows both:

| What changed | Before the fix | With the fix |
| --- | --- | --- |
| Node 18 | works | works |
| Node 20, 22, 24 and 26 | fails | works |
| 1 or 4 CPUs, 512 or 2048 MiB of memory | fails | works |

For a time zone, a language or a country, Bugfork tries every value there is. For a size or a version it tries a few others. Any other part has no list of values, so Bugfork leaves it out. It starts this search by itself as soon as it has the error again, and your agent can read the result.

## When is a bug really fixed?

"The error is gone" is not enough. Bugfork asks three more questions, in its own VMs and without AI:

| Question | How | What happened on real bugs |
| --- | --- | --- |
| **Is the answer right?** | It compares the answer with the one from a copy that works | In [Luxon #1675](https://github.com/moment/luxon/issues/1675), we wrote three wrong fixes that book another time. All three answer 200 and all three are now caught. 40 correct fixes for 16 bugs still pass |
| **Does it stay fixed?** | It sends the same request twice more, without a restart | In [Hono #400](https://github.com/honojs/node-server/issues/400), a fix that we wrote to work only once is now caught |
| **Who else has this problem?** | It sends the request with every other time zone, language or country, to copies of both machines | One user of [Umami](https://github.com/umami-software/umami/issues/4739) reported a broken time zone. In 33 s, Bugfork found 17 that fail. The project's own first fix still left 8 of them, and a [second fix](https://github.com/umami-software/umami/pull/4748) was needed for exactly those 8 |

A wrong answer or an error that comes back fails the check. A person can accept a different answer, the agent cannot. Values that still fail do not fail the check, but the pull request lists them.

The last question only works when the request holds such a value, which was so for 4 of our 20 bugs. The answers in our tests are small, so a large app may give false alarms that we have not seen. The raw results are in [infra/trace](../infra/trace).

## Tested on real bugs

We took 20 bugs from the issue trackers of open-source projects, among them Node.js, Datadog, Payload, Immich, Hono, NextAuth.js, OpenPGP.js and AWS Powertools. Each one depends on something outside the code: a Node version, a setting, the memory, an earlier request, or what is in the database.

- **Same error again:** Bugfork rebuilt all 20 from their records.
- **The line:** in the 19 bugs we diagnosed, it found the line in the app or its libraries where the error first shows up. For some, such as Hono #400, that line only throws the error and the cause is elsewhere.
- **The cause:** for 6 of the 19, changing one value, or the memory, made the same paused request work. For most of the others the cause is the Node version, which is no variable. Bugfork then says which two versions it compared.
- **The fix:** for all 20, a fix passed the check.

We built the diagnosis while looking at these bugs, so they are not unseen ones. Many of them are the real library in a small service that we wrote. [docs/BUGS.md](BUGS.md) lists what is real in each, and [infra/trace/results](../infra/trace/results) has every diagnosis.

## What it cannot do

- It rebuilds the server, not the user's device or your whole database.
- The rebuilt machines have no internet access, so the image must hold everything that is needed to rebuild the app. Replies from outside services, such as a payment API, are not recorded. A failure that depends on one may need a local stand-in.
- The diagnosis is for Node apps. Bugs in a browser, or between several services, are out of scope.
- It tries at most 40 parts of a failure, and only what was recorded. A nested object in the request counts as one part.
- It changes one thing at a time. When two values have to change together, it reports the line and the differences and claims no cause. That happened with Payload.
- A change that works shows what matters, not what the right fix is. That is the job of your agent, and yours.
- The diagnosis compares one run with one run. A failure that comes and goes can mislead it.
