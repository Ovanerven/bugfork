# The demo video

Under 3 minutes. The voice-over is recorded after the edit. Everything in the terminal is a real recording, and every part that is not at normal speed has a label on screen.

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00 | Opening film | No voice |
| 0:36 | Two Claude Code sessions, same prompt typed in both | This is a real bug in RSSHub. A feed fails on the user's server, and works on the developer's machine. Two Claude Code sessions get the same prompt at the same time. The only difference: the one on the right has Bugfork. |
| 0:57 | Sped up, right side finds the cause | The left one has to rebuild the server first. The right one opens a copy of the machine where it already failed. The code asks for six gigabytes of memory. The server has two. |
| 1:15 | Right side shows its result table | Three minutes and four seconds. Fixed, and checked: from 503 to 200. |
| 1:25 | Sped up, left side finishes | The left one gets there too. But it spends its time on building the server's environment, and in this run it needs almost ten minutes. We tested both fixes, and both work. |
| 1:45 | The Payload question is typed | Bugfork also helps when you already have a fix. Payload fixed this bug officially. So we ask: does that fix work for our users? |
| 2:03 | The answer: no | No. It is right for new data. But this user still has old data, and the same request still fails. You want to know that before you ship. |
| 2:24 | The console | To do: record when the new console is ready. Show the failure, its environment, the open forks and the diff. |
| 2:50 | Logo | Bugfork. Twenty real bugs, rebuilt on Virtax. |

## What to keep true

- The race is one filmed run: 596 s without Bugfork, 184 s with it. Say "in this run", not "three times faster". Details: [the race](../infra/race/README.md).
- The 184 s ends at the full answer. The Bugfork session did one extra check after that, which ended at 283 s.
- The Payload task board is a small app we wrote around the real library. The patch is Payload's real fix. The session was told to use Bugfork and to only answer the question.
- Do not say that an agent cannot fix these bugs without Bugfork. It can.

Scripts: [infra/film](../infra/film).
