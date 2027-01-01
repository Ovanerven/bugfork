# Bugfork

<img src="assets/banner.png" alt="Three bug-shaped machines: a saved bug forks into two copies, one still failing and one fixed" width="100%">

**You can't reproduce it. You don't have to.**

Bugfork rebuilds the server where a production bug happened, in a [Virtax](https://virtax.dev) VM that your coding agent can fork.

[**See the 20 real bugs and the results**](https://ovanerven.github.io/bugfork/)

## How it works

1. **Save.** The SDK sits next to your error handling, for example beside Sentry. When a request fails, it sends a small, signed and redacted record: the request, up to 20 earlier ones from that session, the rows you choose, the commit, and what the server was like (Node version, database image, CPUs, memory). Production is never snapshotted.
2. **Rebuild.** Bugfork starts a microVM with the same versions, CPUs and memory and no internet access, and sends the requests again. Only when the same error comes back does it save the whole running machine.
3. **Find the cause.** No AI is used here. See below.
4. **Fix.** Claude Code gets its own copy of the failing machine in about 0.3 s, with the cause already on the table. Bugfork then restarts the app with the new code and sends the user's requests again.
5. **Check the fix for everyone.** The answer has to be right, stay right, and work for other affected users too. See below.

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

The last question only works when the request holds such a value, which was so for 4 of our 20 bugs. The answers in our tests are small, so a large app may give false alarms that we have not seen. The raw results are in [infra/trace](infra/trace).

## Tested on real bugs

We took 20 bugs from the issue trackers of open-source projects, among them Node.js, Datadog, Payload, Immich, Hono, NextAuth.js, OpenPGP.js and AWS Powertools. Each one depends on something outside the code: a Node version, a setting, the memory, an earlier request, or what is in the database.

- **Same error again:** Bugfork rebuilt all 20 from their records.
- **The line:** in the 19 bugs we diagnosed, it found the line in the app or its libraries where the error first shows up. For some, such as Hono #400, that line only throws the error and the cause is elsewhere.
- **The cause:** for 6 of the 19, changing one value, or the memory, made the same paused request work. For most of the others the cause is the Node version, which is no variable. Bugfork then says which two versions it compared.
- **The fix:** for all 20, a fix passed the check.

We built the diagnosis while looking at these bugs, so they are not unseen ones. Many of them are the real library in a small service that we wrote. [docs/BUGS.md](docs/BUGS.md) lists what is real in each, and [infra/trace/results](infra/trace/results) has every diagnosis.

### With and without Bugfork

Claude Code gets the same prompt twice, at the same moment: once with Bugfork and once without. In the recording for our video, RSSHub had a proven fix after 0:45 with Bugfork and 8:47 without.

The same prompt with the newest version, where Claude also gets the line and the cause. More bugs are being run:

| Bug | With Bugfork | Without |
| --- | ---: | ---: |
| RSSHub #23332 | 1:17 | 3:51 |
| aurral #3055 | 0:50 | 1:22 |
| Luxon #1675 | 1:46 | 2:02 |
| NextAuth.js #4363 | 0:53 | 0:44 |

**These numbers are provisional.** The development image that both sides got also held Bugfork's own code for replaying a failure, and Claude without Bugfork opened it in every run. We are measuring again with images that do not have it. The recording for our video did not use that code.

Both sides fixed every bug. These are single runs, so small differences say little. RSSHub ran twice. The first time the search for the cause failed, and it took 1:18 with Bugfork and 3:38 without: there, having the failing machine made the difference, not knowing the cause. The clock starts after Bugfork has rebuilt the failure and looked for the cause, which took 7 to 54 seconds for these four.

In seven earlier pairs, made before Bugfork could find causes, it was faster on 4, slower on 2 and equal on 1. Both sides fixed all seven. The [website](https://ovanerven.github.io/bugfork/) shows every bug, and [docs/BENCHMARK.md](docs/BENCHMARK.md) has the rules.

## Try it

You need Node.js 22.12 or later. No Docker, VM or API key.

```sh
npm install && npm run demo
```

Open <http://127.0.0.1:4310>. This demo **simulates** the microVM and all timings, so that you can look around. The terminal shows how to connect Claude Code to it. If a port is busy, use `BUGFORK_PORT=8788 PORT=4311 npm run demo`.

### On a real Virtax host

1. Set up a Linux host with KVM, Virtax and a registry: [host setup](infra/bootstrap-host.md).
2. On that host, build one of the [real bugs](apps/bugs/README.md) and let Bugfork rebuild it. `--keep` leaves the capsule for you:

```sh
docker build -f apps/bugs/shared/Dockerfile -t bugfork-replay .
apps/bugs/rsshub/build.sh
npx tsx infra/live-bug.ts rsshub 1 --keep
```

3. `bugfork list` gives the capsule's id, and `bugfork show <id>` prints what Bugfork found.

Bugfork compares with your development setup when you set `BUGFORK_DEV_IMAGE`, and `BUGFORK_DEV_MEMORY_MIB` if yours has more memory. Without them it still finds the line.

## Add it to your app

The SDK is in this repo and not on npm yet. With Hono:

```ts
import { createBugfork } from "@bugfork/sdk";
import { hono } from "@bugfork/sdk/hono";

const bugfork = createBugfork({
  app: { name: "feeds", commit: process.env.APP_COMMIT!, runtime: "node22" },
  endpoint: process.env.BUGFORK_ENDPOINT!, // ends in /api/ingest
  ingestSecret: process.env.BUGFORK_INGEST_SECRET!,
  hmacKey: process.env.BUGFORK_HMAC_KEY!,
  policy: { keep: ["query.timezone"] }, // everything else is redacted
});
const hooks = hono(bugfork, { sessionKey: (c) => c.get("userId") });
app.use("/api/*", hooks.middleware).onError(hooks.onError);
```

You also build one replay image of your app: the app with two extra endpoints, to load rows and to report its health. There are adapters for Next.js, Hono, Express, Sentry, PostHog, Cloudflare Workers, AWS Lambda and OpenTelemetry. [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) says which of them we ran for real and which only in tests.

Connect Claude Code with `BUGFORK_API` and `BUGFORK_TOKEN` set:

```sh
npm run build
claude mcp add bugfork -- node "$PWD/packages/mcp/dist/cli.js"
```

After the check passes, `bugfork pr <capsule id>` opens a pull request with exactly the change that passed.

## What it cannot do

- It rebuilds the server, not the user's device or your whole database.
- The rebuilt machines have no internet access, so the image must hold everything that is needed to rebuild the app. Replies from outside services, such as a payment API, are not recorded. A failure that depends on one may need a local stand-in.
- The diagnosis is for Node apps. Bugs in a browser, or between several services, are out of scope.
- It tries at most 40 parts of a failure, and only what was recorded. A nested object in the request counts as one part.
- It changes one thing at a time. When two values have to change together, it reports the line and the differences and claims no cause. That happened with Payload.
- A change that works shows what matters, not what the right fix is. That is the job of your agent, and yours.
- The diagnosis compares one run with one run. A failure that comes and goes can mislead it.

## Safety

- Only the signed, redacted record leaves your app. The SDK drops free text and headers unless you keep them, and always drops card data and secrets that it recognizes.
- Rebuilt machines and forks have no internet access. Model API keys stay outside them. The debugger is switched on only in forks, never in production.
- Capsules expire after 7 days. `bugfork purge --subject <hashedId>` deletes one person's data, and an audit log records every fork, command and change.

Read [docs/SAFETY.md](docs/SAFETY.md) before you send real data. It is not legal advice.

## Made during the hackathon

All Bugfork code in this repo was written for the Virtax Holiday Hackathon, from 30 December 2026: the SDK, the service and command line, the diagnosis, the MCP server, the console, the 20 reproductions and the benchmark. The open-source projects, their fixes and Virtax are the work of others, under their own licenses.

[Apache-2.0](LICENSE)
