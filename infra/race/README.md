# The race: with and without Bugfork

Two Claude Code sessions get the same bug at the same moment. The folder, prompt, model and limits are the same. Both can use Docker, and neither can search the web or read this repo. The only difference is the Bugfork MCP server. The prompt does not mention Bugfork.

The bug is [RSSHub #23332](https://github.com/DIYgod/RSSHub/issues/23332), as its users reported it: the feed answers 503 on the server and works on the developer's machine.

| 31 Dec 2026, one run | Time | Turns | API price | Its fix in the rebuilt production failure |
| --- | ---: | ---: | ---: | --- |
| Without Bugfork | 548 s | 24 | $0.87 | Works |
| With Bugfork | 171 s | 16 | $0.50 | Works |

Both found the cause and fixed it. Without Bugfork, most of the time went into building the server's image and a test that fails in the same way. That session also lost some time to mistakes in its own commands. An agent never does the same thing twice, so another run gives other times.

An earlier attempt does not count: the server's disk was full, so commands in the fork hung. We stopped both sides.

## Run it

On a Mac with Docker and Claude Code, with a [running service](../bootstrap-host.md) on port 8787 that holds the RSSHub capsule:

```sh
export BUGFORK_TOKEN=... BUGFORK_CAPSULE=cap_...
npm run build -w @bugfork/mcp
infra/race/race.sh setup <RSSHub repo at the production version>
infra/race/race.sh rehearse one   # in the background, prints both times
infra/race/race.sh judge one      # tries both fixes in the production failure
```

## Record it

1. Pull `node:24.15.0-trixie` and `node:24.15.0-trixie-slim` first, so the download is not part of the race. Delete images that an earlier take built.
2. Run `infra/race/race.sh film`. It opens two Terminal windows side by side. `RACE_WIDTH`, `RACE_HEIGHT` and `RACE_FONT` change their size.
3. The first time, each window asks if you trust the folder. Accept in both, close them, and run `film` again.
4. Start the screen recording. Press Enter in the first terminal: both sides start.
5. After both are done, run `infra/race/race.sh judge film`.

Show one clock for both sides. If you speed the recording up, say so on screen. Say how many takes you made.
