# Payload 3.72.0 task board and PostgreSQL 17.12 in one image. Build from the repo root, see build.sh.
# DB_BASE and NODE_BASE have to share a libc: both bookworm, or both alpine.
ARG DB_BASE=postgres:17.12-bookworm
ARG NODE_BASE=node:22.24.0-bookworm-slim

FROM ${NODE_BASE} AS deps
WORKDIR /app
COPY apps/bugs/payload/app/package.json apps/bugs/payload/app/package-lock.json ./
# Payload and its database packages are tracked under packages/, so they can be patched.
RUN npm ci --omit=dev --no-audit --no-fund && mkdir packages \
 && mv node_modules/payload packages/payload && ln -s ../packages/payload node_modules/payload \
 && for p in db-postgres drizzle; do mv node_modules/@payloadcms/$p packages/$p && ln -s ../../packages/$p node_modules/@payloadcms/$p || exit 1; done \
 && find packages -name node_modules -prune -o \( -name '*.map' -o -name '*.d.ts' \) -type f -exec rm {} +

FROM ${DB_BASE}
ARG DB_BASE
ARG APP_IMAGE=bugfork-payload:3.72.0
RUN if command -v apk >/dev/null; then apk add --no-cache git libstdc++; \
    else apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*; fi
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
# Not the base image's PGDATA: that path is a VOLUME, so nothing written to it at build time is kept.
ENV PGDATA=/var/lib/capsule-pg NODE_ENV=production PAYLOAD_SECRET=capsule-replay-not-a-secret \
    CAPSULE_COMMIT=fbf48d2e1962 APP_IMAGE=${APP_IMAGE} DB_IMAGE=${DB_BASE}
COPY --from=deps /app /app
COPY apps/bugs/payload/app/*.mjs /app/
COPY --from=bugfork-replay /opt/capsule /opt/capsule
COPY apps/bugs/payload/bug.mjs /opt/capsule/bug.mjs
WORKDIR /app
# The cluster gets the locale the official image uses. Payload creates its tables once, here.
RUN mkdir -p "$PGDATA" /captures && chown postgres:postgres "$PGDATA" \
 && gosu postgres initdb -D "$PGDATA" --auth=trust --locale en_US.utf8 --encoding UTF8 >/dev/null \
 && gosu postgres pg_ctl -D "$PGDATA" -o '-c listen_addresses=127.0.0.1 -k /tmp' -l /tmp/pg.log -w start \
 && gosu postgres createdb -h /tmp taskboard \
 && NODE_ENV=development DATABASE_URL=postgresql://postgres@127.0.0.1:5432/taskboard \
    node --input-type=module -e 'import { getPayload } from "payload"; import config from "./config.mjs"; await getPayload({ config }); process.exit(0)' \
 && gosu postgres pg_ctl -D "$PGDATA" -w stop && rm /tmp/pg.log \
 && ln -s /opt/capsule/restart.mjs /usr/local/bin/capsule-restart
# /app is its own repository with one commit, so `git diff` shows exactly what was patched in a fork.
RUN git config --system --add safe.directory /app && git init -q -b main \
 && printf 'node_modules\n' >>.git/info/exclude && git add -A \
 && GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    git -c user.name="Bugfork Build" -c user.email=build@example.com commit -q -m "Task board on Payload 3.72.0 with the Bugfork hook"
EXPOSE 8080
CMD ["node","/opt/capsule/supervisor.mjs"]
