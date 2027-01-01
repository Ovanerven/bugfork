# @bugfork/service

Takes a signed bundle, reproduces the error in a Virtax machine with egress off, captures a point, and serves forks of it over HTTP and the `bugfork` CLI. Host setup and every setting: [infra/bootstrap-host.md](../../infra/bootstrap-host.md).

## Run

From the monorepo root with Node 22 or newer. `--fake` uses a simulated cluster: nothing is booted and its timings mean nothing.

```sh
npm install
npm test -w @bugfork/service

BUGFORK_INGEST_SECRET=dev-secret node packages/service/bin/bugfork.js reproduce packages/service/fixtures/ledgerly-bundle.json --fake
BUGFORK_INGEST_SECRET=dev-secret BUGFORK_TOKEN=dev node packages/service/bin/bugfork.js serve --fake
```

Against a cluster, set `VIRTAX_API`, `VIRTAX_API_KEY`, `BUGFORK_APP_IMAGE`, `BUGFORK_INGEST_SECRET` and `BUGFORK_TOKEN`.

```
bugfork serve | reproduce <bundle.json> [--replace] | list | show <id> | open <id> [--rm]
        fork <id> | reset <machineId> | purge --subject <hashedId> | sweep
        pr <capsule> [--fork <machineId>] [--repo <path>] [--path <subdir>] [--base <branch>]
           [--exclude <pattern>]... [--allow-ci] [--dry-run]
```

## Environment match

The replay VM is chosen from `environment` in the bundle. The record's `matched` says what it really got, and its `notes` say where that differs from what was recorded.

| Variable | Default | |
| --- | --- | --- |
| `BUGFORK_REPLAY_IMAGES` | none | JSON object from a recorded image to a replay image: `{"postgres:17.12-trixie":"10.0.0.2:5000/umami-trixie"}` |
| `BUGFORK_APP_IMAGE` | none | used only when no recorded image chooses one |
| `BUGFORK_CPUS`, `BUGFORK_MEMORY_GIB` | `2`, `2` | size when production's was not recorded, used as set |
| `BUGFORK_MAX_CPUS` | `4` | limit on a recorded CPU count, at most 64 |
| `BUGFORK_MIN_MEMORY_MIB`, `BUGFORK_MAX_MEMORY_MIB` | `512`, `4096` | limits on recorded memory |

- One replay image holds the app and its services. Every recorded service image must be in the map, and all must lead to the same replay image, or nothing boots. Matching is on the exact string.
- A recorded app image takes part when it is in the map. When it is not, a note says so.
- Only images you configured are booted, never a reference from a bundle. A reference without a tag or digest gets `:<bundle.app.commit>`.
- A fraction of a CPU is rounded up, then CPUs and memory are held within the limits.
- **Memory:** production's limit was for the app alone, but the replay VM holds the kernel, the app and its services. It boots with the recorded size and no more, so memory is tighter than in production.
- The architecture is the replay image's. When it differs from the recorded one, a note says so.
- One service process serves one app: the app port, restart command and image map are per process.

`BUGFORK_PREWARM_COMMITS` (comma-separated) makes `serve` import every configured image, the developer's too, for those commits at startup. The service keeps one unused disk of each configured image, of the commit it saw last, so that the cluster does not have to import it from the start again. An imported disk that no machine took is removed after 30 minutes.

## What the failure needs

After a capsule is captured, up to two control runs look for the same error again, side by side and with egress off. They run in the background: the capsule can be forked at once, and their outcome never changes its status. One capsule's controls run at a time.

| Control | What it runs | Runs when |
| --- | --- | --- |
| `dev-environment` | the developer's image: seed, trail, trigger | `BUGFORK_DEV_IMAGE` is set, and its image or size differs from `matched` |
| `no-history` | a fork of the seeded machine: the trigger only | the bundle has a trail |

| Variable | Default | |
| --- | --- | --- |
| `BUGFORK_DEV_IMAGE` | none | the developer's environment; without a tag or digest it gets `:<bundle.app.commit>` |
| `BUGFORK_DEV_CPUS`, `BUGFORK_DEV_MEMORY_MIB` | the matched size | size of the developer's machine; set them when the cause is the size |

`needs.verdict` comes from the controls that finished. A control shows that the failure is absent only when the original fingerprint did not come back and the request answered 2xx or 3xx, the same rule as verify.

1. `environment`: `dev-environment` shows it is absent. This also wins when both do, because that run had the whole history and still worked.
2. `history`: otherwise, `no-history` shows it is absent.
3. `not-isolated`: otherwise.

A control that could not finish (no boot, no seed, a timeout) is a failed `control` step in the timeline and counts for nothing. When none finished there is no `needs`.

A bundle with a trail costs one extra capture before the capsule can be forked: the seeded machine, which `no-history` starts from. It is removed after the controls, as are their machines.

## Bursts: one bug, one machine

A failure with the same app name, commit, error fingerprint and matched environment (image, CPUs, memory) as an existing capsule is a **repeat**. It raises that capsule's `occurrences` and boots nothing. `POST /api/ingest` answers 202 for a new capsule, and 200 with the capsule's id for a repeat or a retry.

A capsule takes repeats while it is being reproduced, and once captured until it expires. A failed or not-reproduced one takes them for 10 minutes after its last step; after that the next occurrence is tried again in a new capsule. Repeats do not extend `expiresAt`.

A repeat's bundle is never written to disk. Only its id and hashed subjects are kept (the newest 1000), so that `show`, `GET /api/capsules/:id` and `fork` also find the capsule by that id. `purge --subject` erases every capsule whose own bundle names the subject. A capsule that knows the subject only from a repeat stays, loses that entry, and is listed as `unlinked`. Counts stay. Expiry and purge delete all entries.

### Diagnosis

After the control runs, the service looks for the cause in forks, without a model (`src/diagnose.ts`). It needs a Node app in `/app`.

1. The same request goes to the failing copy and, when a control run worked, to that working copy. A small program in the fork (`src/probe.cjs`) turns on Node's own debugger and notes every error. The first one that only the failing copy throws is where it starts. Without a working copy it is the error that production reported.
2. Both copies stop on the lines that led there, and their variables are compared.
3. The failing copy is paused on such a line and saved as a point, with the request half done. Each difference gets a fork in which only that value is changed. When `BUGFORK_DEV_MEMORY_MIB` is more than production's memory, one fork grows to that size instead. One fork is left alone, and has to fail as before.
4. A change is the `cause` when the request then works and answers the same as the working copy. When no change gives that answer, one that only avoids the error is reported, with `sameAnswer: false`. Without a working copy there is nothing to compare with, and `sameAnswer` is left out.

At most 5 differences on 3 lines are tried. All forks and points are removed again. Values that look secret, by their name or their form, show as `[hidden]` in the result: a variable can hold a setting from the app's own image. This is a pattern match, so it is no guarantee. The result is `diagnosis` on the record, and `BUGFORK_DIAGNOSE=off` turns it off. Every step is one run, so a failure that comes and goes can mislead it. Keep well over 10 GB of the storage pool free: below that, Virtax lets writes wait.

### The working copy's answer

When a control run worked, the service asks that copy again in a second fork, which goes through what a fix goes through: the requests, a restart, the seed and the requests again (`src/answer.ts`). Both answers are kept in the service, out of reach of any fork, and are erased on expiry or purge. What differs between the two, such as an id or a time, is left out of the comparison.

### Other values that fail

When the developer's copy works and the request holds a time zone, a locale or a country, the service sends the request with every other value that Node in the machine knows, to forks of both copies (`src/neighbours.ts`). Everything is sent twice, in new forks and in the opposite order. A value is affected when it gives the reported error in production's copy and works in the developer's, both times. The result is `neighbours` on the record. One run over the list stops after 30 s, and the result then says that it is a sample. Cookies and form bodies are not read.

### One part at a time

After that, the service changes one part of the failure at a time and sends the same requests again (`src/space.ts`). A field of the request, a row, a flag or a setting is left out, in a fork. Half and double production's memory, and 1 and double its CPUs, each get a new machine, within the limits of this service. So does every image in `BUGFORK_TRY_IMAGES`, a JSON object from a name to an image, such as `{"Node 20.20.2":"10.0.0.2:5000/app:node20"}`. A part matters when the request works without it. At most 40 parts are tried, and a table with more than 8 rows is emptied as a whole. The result is `space` on the record. `bugfork elsewhere <machineId>` runs the sizes and versions again with the change in a fork. `infra/trace/space` has the results for 19 real bugs.

`BUGFORK_MAX_REBUILDS` (default `2`) is how many reproductions one process runs at once. The rest wait in arrival order with status `received`.

`serve` picks up after a process that died, at start and on every sweep: a capsule that was only received is started again, an interrupted one becomes `failed` and its machine is removed, a captured one keeps its point and gets its control runs again if they had not ended. A network made for a machine that never came is removed after 30 minutes. A machine whose id was not yet saved when the process died is not found by this.

`reproduce` of a repeat says which capsule took it and exits 1; `--replace` runs it anyway.

## HTTP API

`POST /api/ingest` is authenticated by `x-capsule-signature`. Everything else needs `Authorization: Bearer $BUGFORK_TOKEN`. `x-capsule-actor` optionally names the caller in the audit log. Errors are `{error}`.

| Route | Answer |
| --- | --- |
| `GET /api/capsules`, `GET /api/capsules/:id` | records |
| `POST /api/capsules/:id/forks` `{purpose, by}` | `{machineId}` |
| `POST /api/forks/:m/exec` `{argv, timeoutSec?}` | `{code, stdout, stderr}` |
| `GET /api/forks/:m/files?path=`, `PUT` `{path, content}` | `{content}`, `{ok}` |
| `POST /api/forks/:m/replay` | `{status, fingerprint?, reproduced, body}` |
| `POST /api/forks/:m/verify` `{expectStatus?}`, body optional | `{passed, reproduced, fingerprint?, status, expectStatus?, answer?, again?, neighbours?, ms, steps}` |
| `POST /api/forks/:m/apply` `{patch}` | `{ok}`, or 409 when it does not apply |
| `POST /api/forks/:m/reset` | `{machineId, ms}` |
| `GET /api/forks/:m/diff` | `{patch}` |
| `GET /api/forks/:m/verified-diff` | `{machineId, patch, verifiedAt, status, expectStatus?, answer?, stillFail?}`, or 409 |
| `DELETE /api/forks/:m` | `{ok}` |
| `GET /api/audit` | entries |

## Replay, verify, reset

- **replay** sends only the trigger to the app as it runs, with the memory of the failing moment. It does not load edited code.
- **verify** checks a fix. It restarts the app (`BUGFORK_RESTART_CMD`, default `ledgerly-restart`), waits for health, seeds the bundle's state, then replays the trail and the trigger. `passed` means the trigger answered 2xx or 3xx without the original fingerprint. When the right answer really is a 4xx, send `expectStatus` (200 to 499): the trigger must then answer exactly that, still without the fingerprint, and the answer, audit log and timeline name it. It changes the fork's database and memory. After that it looks at three more things:
  - `answer`: `same`, `different` or `not-compared`, next to the working copy's answer. A different one does not pass, unless a person runs `bugfork verify <machineId> --accept-answer`. The pull request says so. The agent sees which fields are wrong, not the expected values.
  - `again`: the trigger twice more, without a restart. Only the original error fails the check, because a second POST may rightly be refused.
  - `neighbours`: the affected values from above. What still fails is in `stillFail` and in the pull request, and does not change `passed`. A verify that runs before that search has ended does not have it.
- **reset** replaces the fork with a new one from the point. Edits are gone; take `diff` first and `apply` it to keep them.

The token a seed needs is kept beside each record on disk, never in an API answer, and is deleted when the capsule expires or is purged.

## Pull request

`bugfork pr <capsule>` opens a pull request from a fork's diff, only when exactly that diff passed verify. Run it where your `git` and `gh` logins are. With `BUGFORK_API` and `BUGFORK_TOKEN` set it reads from that service, so it works on a laptop without Virtax.

- It takes the only fork that passed; with several, name one with `--fork`.
- `--repo` is your clone of the app (default: here). `--path` is where the image's `/app` lives in it.
- It commits on top of the captured commit in a temporary worktree, pushes `bugfork/<capsule id>` to `origin` and runs `gh pr create`. It does not merge, and your working tree, index and branches are not touched.
- Files the diff changes that are not in that commit (only in the replay image) are left out and named. `--exclude` leaves out more; `*` stays in one directory, `**` does not.
- It refuses symlinks, submodules, `.gitattributes`, `.gitmodules` and, without `--allow-ci`, CI files. No git hooks run.
- `--dry-run` shows the files, title and body, and pushes nothing.
- The diff holds everything changed since the point was taken, also what an agent committed. Files that `.gitignore` covers are not in it.

## Webhook

Set `BUGFORK_WEBHOOK_URL` to be told once per capsule, after its control runs, so that the message can name the verdict. Repeats send nothing. `BUGFORK_CONSOLE_URL` adds a link to the capsule, `BUGFORK_WEBHOOK_SECRET` signs the request. A Slack incoming webhook URL works as it is.

```json
{
  "text": "ledgerly: InvoiceTotalNegativeError is ready to fork. It fails in production's environment and works in yours.",
  "metadata": {
    "event_type": "capsule_captured",
    "event_payload": { "id": "cap_...", "app": "ledgerly", "error": "InvoiceTotalNegativeError", "verdict": "environment", "occurrences": 3, "url": "http://console/#cap_..." }
  }
}
```

`verdict`, `occurrences` and `url` are there when known. Nothing else of the bundle is sent. With a secret, `x-bugfork-signature` is `sha256=` and the hex HMAC-SHA256 of `<x-bugfork-timestamp>.<body>`. It tries three times on network errors, 429 and 5xx, follows no redirects, and a failure changes nothing about the capsule.
