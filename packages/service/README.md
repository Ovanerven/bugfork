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
```

## HTTP API

`POST /api/ingest` is authenticated by `x-capsule-signature`. Everything else needs `Authorization: Bearer $BUGFORK_TOKEN`. `x-capsule-actor` optionally names the caller in the audit log. Errors are `{error}`.

| Route | Answer |
| --- | --- |
| `GET /api/capsules`, `GET /api/capsules/:id` | records |
| `POST /api/capsules/:id/forks` `{purpose, by}` | `{machineId}` |
| `POST /api/forks/:m/exec` `{argv, timeoutSec?}` | `{code, stdout, stderr}` |
| `GET /api/forks/:m/files?path=`, `PUT` `{path, content}` | `{content}`, `{ok}` |
| `POST /api/forks/:m/replay` | `{status, fingerprint?, reproduced, body}` |
| `POST /api/forks/:m/verify` `{expectStatus?}`, body optional | `{passed, reproduced, fingerprint?, status, expectStatus?, ms, steps}` |
| `POST /api/forks/:m/apply` `{patch}` | `{ok}`, or 409 when it does not apply |
| `POST /api/forks/:m/reset` | `{machineId, ms}` |
| `GET /api/forks/:m/diff` | `{patch}` |
| `DELETE /api/forks/:m` | `{ok}` |
| `GET /api/audit` | entries |

## Replay, verify, reset

- **replay** sends only the trigger to the app as it runs, with the memory of the failing moment. It does not load edited code.
- **verify** checks a fix. It restarts the app (`BUGFORK_RESTART_CMD`, default `ledgerly-restart`), waits for health, seeds the bundle's state, then replays the trail and the trigger. `passed` means the trigger answered 2xx or 3xx without the original fingerprint. When the right answer really is a 4xx, send `expectStatus` (200 to 499): the trigger must then answer exactly that, still without the fingerprint, and the answer, audit log and timeline name it. It changes the fork's database and memory.
- **reset** replaces the fork with a new one from the point. Edits are gone; take `diff` first and `apply` it to keep them.

The token a seed needs is kept beside each record on disk, never in an API answer, and is deleted when the capsule expires or is purged.
