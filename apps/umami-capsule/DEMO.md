# Umami #4739: the timezone bug that only production has

Umami 3.4.1, [issue 4739](https://github.com/umami-software/umami/issues/4739). A browser set to `America/Buenos_Aires` gets
empty charts: Postgres error 22023, `time zone "America/Buenos_Aires" not recognized`. Same Umami, same Postgres
17.12: the Debian 13 image (production) rejects the name, the Debian 12 image (developer laptop) accepts it.

Umami has no timezone column. The browser keeps the choice in localStorage (`umami.timezone`) and sends it as
`?timezone=` on each request, so the capsule takes it from the failing request and records it on the user row.

## Build

From the repo root, after `npm install`. For the complete Virtax path, see the
[host build and signed-file walkthrough](../../infra/bootstrap-host.md#5-the-app-image-host).

```sh
apps/umami-capsule/scripts/prepare.sh   # clone v3.4.1, apply patches/bugfork-sdk.patch (the only change to Umami)
docker build -f apps/umami-capsule/Dockerfile -t capsule-umami:3.4.1 .
# amd64 host:
docker buildx build --platform linux/amd64 -f apps/umami-capsule/Dockerfile -t <registry>/capsule-umami:3.4.1 --push .
```

The [Virtax run](../../infra/killtest/RESULTS.md) used an x86-64 host. Capture and replay must run the
same image because the error fingerprint is taken from the built server files.

## Video: works on my machine

In `apps/umami-capsule/`:

```sh
scripts/seed-demo.sh        # both stacks: user demo / capsule-demo, 2000 events over 7 days
scripts/trigger.sh dev      # developer (bookworm): HTTP 200 and the chart data
scripts/trigger.sh prod     # production (trixie): HTTP 500
ls .local/prod/             # the capsule the SDK just wrote

q="select version(); select name from pg_timezone_names where name ilike '%buenos%'"
docker compose -f docker-compose.dev.yml  exec db psql -U postgres -c "$q"   # both spellings
docker compose -f docker-compose.prod.yml exec db psql -U postgres -c "$q"   # only America/Argentina/Buenos_Aires
```

The UI is on <http://localhost:3471> (prod) and <http://localhost:3472> (dev). Choose the timezone under
Settings, Preferences.

The bundle records `postgres:17.12-trixie` and `legacyTimezoneAliases: absent`. That is the evidence that the
environment, not the code path, separates the two machines.

On Docker Desktop, to send the capsule to a reachable service as well as writing the file,
export the matching `BUGFORK_INGEST_SECRET` and a separate `BUGFORK_HMAC_KEY` first.

```sh
BUGFORK_ENDPOINT=http://host.docker.internal:8787/api/ingest \
  docker compose -f docker-compose.prod.yml up -d --force-recreate --no-deps app
scripts/trigger.sh prod
```

## Service settings

| Setting | Value | Why |
| --- | --- | --- |
| `BUGFORK_REPLAY_IMAGES` | `{"postgres:17.12-trixie":"<registry>/capsule-umami:3.4.1"}` | The bundle records this Postgres image. Without an entry for it, nothing boots |
| `BUGFORK_DEV_IMAGE` | `<registry>/capsule-umami:3.4.1-bookworm` | The developer's environment, built with `--build-arg DB_BASE=postgres:17.12-bookworm`. The control run answers 200 there, and the verdict is `environment` |
| `BUGFORK_RESTART_CMD` | `capsule-restart` | The default is Ledgerly's |
| `BUGFORK_APP_PORT` | `8080` (default) | The shim |
| `BUGFORK_HEALTH_TIMEOUT_SEC` | `180` | Also the time limit of the restart inside verify. A rebuild took 18 to 31 s locally |
| `BUGFORK_CPUS`, `BUGFORK_MEMORY_GIB` | `2`, `2` (defaults) | Measured size |
| `BUGFORK_INGEST_SECRET` | same as the app's | |

The image is 916 MB compressed and 3.7 GB unpacked.

## The agent's tool sequence

Bugfork MCP server, `BUGFORK_API` pointing at the service. `<id>` is the `cap_...` id.

1. `capsule_list {}`, then `capsule_show {id}` for the error, trigger path and timeline. In the console's
   **Bundle** tab, find `timezone=America/Buenos_Aires` and the environment (`postgres:17.12-trixie`, aliases absent).
2. `capsule_fork {id}`
3. `capsule_replay {id}`: status 500, `reproduced: true`.
4. `capsule_exec {id, argv: ["grep","-m1","22023","/var/log/capsule/umami.log"]}`
5. `capsule_exec {id, argv: ["psql","-h","127.0.0.1","-U","postgres","-d","umami","-c","select name from pg_timezone_names where name ilike '%buenos%'"]}`

   ```
                 name
   --------------------------------
    America/Argentina/Buenos_Aires
   (1 row)
   ```

6. `capsule_exec {id, argv: ["grep","-rn","normalizeTimezone\\|TIMEZONE_MAPPINGS\\|TIMEZONE_LEGACY","src/lib"]}`,
   then `capsule_read {id, path: "src/lib/date.ts"}`
7. `capsule_apply {id, patch}` (or `capsule_write` with the whole file):

   ```diff
   --- a/src/lib/date.ts
   +++ b/src/lib/date.ts
   @@ -126,6 +126,7 @@
    };
    
    const TIMEZONE_MAPPINGS: Record<string, string> = {
   +  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
      'Asia/Calcutta': 'Asia/Kolkata',
    };
    
   ```

8. `capsule_verify {id}`: rebuilds, restarts, seeds, replays. `passed: true`, status 200.
9. `capsule_diff {id}`, then `capsule_close {id}`.

Do not judge the edit with `capsule_replay`: the old build runs until `capsule_verify`. Umami's log is
`/var/log/capsule/umami.log`, and a failed build shows there and in the verify error.

## Compared with the upstream fix

`patches/upstream-fix.patch` is upstream commit `cebd7319da`, released in 3.5.0.

| | Small agent fix above | Upstream |
| --- | --- | --- |
| Where | one alias in `TIMEZONE_MAPPINGS` in `date.ts` | `normalizeTimezone` now uses the shared `TIMEZONE_LEGACY` map in `constants.ts` |
| Covers | `America/Buenos_Aires` | also Catamarca, Cordoba, Jujuy, Mendoza, Rosario, and the existing legacy Asian and other names |
| Also | | removes a wrong `Asia/Jayapura` mapping and adds tests |

`capsule_verify` passes both, because the capsule replays one user's request. On the trixie image
`America/Cordoba`, `Mendoza`, `Catamarca`, `Jujuy`, `Rosario` and `Asia/Calcutta` are all missing too, so a good
prompt asks the agent to check `pg_timezone_names` for sibling aliases. The diff above is an example we ran by
hand, not the output of an agent run.

## Local end to end, without Virtax

```sh
scripts/e2e-local.sh        # newest capture, or pass a bundle path
```

It boots the replay image with no network at 2 CPU / 2 GiB and uses the service's own seed and replay code through
`docker exec`: same fingerprint, then the upstream patch, `capsule-restart`, and a 200.

## How replay works

- One image: `postgres:17.12-trixie` plus Node 22 and the Umami build. `/app` is a git repository with one commit.
- A shim on 8080 serves health and seed, proxies to Umami on 3000 and adds `x-capsule-fingerprint` to a 5xx.
- The bundle carries no credentials. Seeding gives the user a throwaway password, and the shim signs in for
  requests that have no `Authorization` header. This happens only with `CAPSULE_MODE=replay`.
- Events are not copied. The bundle holds their count and a generator seed, so the rows are synthetic.
- `capsule-restart` rebuilds when `src` changed. Next is limited to two page-data workers: with its default it was
  killed for lack of memory at 2 GiB.

## Stop

```sh
docker compose -f docker-compose.prod.yml down -v
docker compose -f docker-compose.dev.yml down -v
```

## Recorded investigation

The [agent run](../../infra/killtest/RESULTS.md) includes the broader timezone check and
[actual patch](../../infra/killtest/claude-code-fix.patch). The [shot list](../../docs/VIDEO.md)
shows how to inspect the recorded tool calls.
