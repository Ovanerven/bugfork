# The race: with and without Bugfork

Two Claude Code sessions get the same bug at the same moment. The folder, prompt, model and limits are the same. Both can use Docker, and neither can search the web or read this repo. The only difference is the Bugfork MCP server. The prompt does not mention Bugfork.

The bug is [RSSHub #23332](https://github.com/DIYgod/RSSHub/issues/23332), as its users reported it: the feed answers 503 on the server and works on the developer's machine.

| One run each | Without Bugfork | With Bugfork | Both fixes in the rebuilt production failure |
| --- | ---: | ---: | --- |
| Filmed, 1 Jan 2027 | 596 s | 184 s | Work |
| In the background, 31 Dec 2026, with a longer prompt | 548 s | 171 s | Work |

Both sides found the cause and made almost the same fix. Without Bugfork, most of the time went into building the server's image and a small Linux machine that fails in the same way. An agent never does the same thing twice, so another run gives other times.

- The time stops at the full answer. In the filmed run, the Bugfork side had also started a Docker build. When it finished, that side ran one more check on its own and ended at 283 s.
- Two attempts do not count, and we stopped both sides each time. In one, the server's disk was full, so commands in the fork hung. In the other, a macOS permission dialog came up over the recording.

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

Needs iTerm, ffmpeg, and Screen Recording permission for your terminal.

1. Pull `node:24.15.0-trixie` and `node:24.15.0-trixie-slim` first, so the download is not part of the race. Delete images that an earlier take built.
2. The first time, run `infra/race/race.sh _agent without` and `_agent with`, and accept that you trust the folder.
3. Turn on Do Not Disturb. Run `infra/film/film.sh take.mp4` and leave the computer alone.
4. Run `infra/race/race.sh judge <name>`.
5. Cut it: `infra/film/cut.py take.mp4 race.mp4 14.6-36.5@1 36.5-66@4 ...`. Every part that is not at normal speed gets a label.

The window is a real iTerm window with two real Claude Code sessions. A script types the prompt, with the same rhythm on both sides, and shows the clock. The typed `claude` is a shell function that adds the shared limits from `race.sh`, and on the right side the Bugfork server.
