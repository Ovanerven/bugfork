# Ledgerly

Demo SaaS billing app for Repro Capsule. All data is synthetic.

## Run

    # from capsule/
    npm install
    CAPSULE_DIR=$PWD/apps/ledgerly/.data/capsules npm start -w ledgerly   # http://localhost:8080
    apps/ledgerly/scripts/trigger-bug.sh http://localhost:8080

    # Docker
    docker compose -f apps/ledgerly/docker-compose.yml up --build

Without `DATABASE_URL` the app uses embedded PGlite (in memory, or on disk with `PGLITE_DIR`).
With `PGLITE_DIR` or a real Postgres the data survives a restart, which shows that a fresh
process does not crash. `npm run seed -w ledgerly -- --reset` restores the seed.

Tests: `npm test -w ledgerly`. Check the fix: `apps/ledgerly/scripts/verify-fix.sh`.

## In the image

- App log: `/var/log/ledgerly.log`.
- `ledgerly-restart` restarts the app and waits for it; non-zero exit plus the log tail if it does not come up.
- In replay mode an app that exits (even at startup) leaves Postgres and the machine running until the next restart.

## Conventions

- Auth is deliberately trivial: header `x-tenant-id` (`ten_kobe`, `ten_alpine`, ...) is trusted as is.
- `plans.unit_price` is in major units; invoice amounts are in minor units (JPY exponent 0, EUR/USD 2).

## Environment

| Variable | Meaning |
|---|---|
| `PORT` | default 8080 |
| `DATABASE_URL`, `PGLITE_DIR` | database |
| `CAPSULE_ENDPOINT`, `CAPSULE_INGEST_SECRET`, `CAPSULE_HMAC_KEY` | send bundles to a service |
| `CAPSULE_DIR` | write bundles to disk |
| `CAPSULE_MODE=replay`, `CAPSULE_TOKEN`, `CAPSULE_CLOCK` | replay mode |
| `CAPSULE_COMMIT` | commit reported in bundles and health (default: git HEAD) |
