# A deployment service on Kysely 0.27.1 with PostgreSQL 17.12 in one image. Build from the repo root, see build.sh.
# DB_BASE and NODE_BASE have to share a libc: both bookworm, or both alpine.
ARG DB_BASE=postgres:17.12-bookworm
ARG NODE_BASE=node:22.24.0-bookworm-slim

FROM ${NODE_BASE} AS deps
WORKDIR /app
COPY apps/bugs/kysely-migrations/app/ ./
# Kysely is tracked under packages/, so it can be patched.
RUN npm ci --omit=dev --no-audit --no-fund && mkdir packages && mv node_modules/kysely packages/kysely && ln -s ../packages/kysely node_modules/kysely \
 && find packages \( -name '*.map' -o -name '*.d.ts' \) -type f -exec rm {} +

FROM ${DB_BASE}
ARG DB_BASE
ARG APP_IMAGE=bugfork-kysely-migrations:prod
RUN if command -v apk >/dev/null; then apk add --no-cache git libstdc++; \
    else apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*; fi
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
# Not the base image's PGDATA: that path is a VOLUME, so nothing written to it at build time is kept.
ENV PGDATA=/var/lib/capsule-pg NODE_ENV=production CAPSULE_COMMIT=0a27b1c0 APP_IMAGE=${APP_IMAGE} DB_IMAGE=${DB_BASE}
COPY --from=deps /app /app
COPY --from=bugfork-replay /opt/capsule /opt/capsule
COPY apps/bugs/kysely-migrations/bug.mjs /opt/capsule/bug.mjs
WORKDIR /app
# The first deployment happens here.
RUN mkdir -p "$PGDATA" /captures && chown postgres:postgres "$PGDATA" \
 && gosu postgres initdb -D "$PGDATA" --auth=trust --locale en_US.utf8 --encoding UTF8 >/dev/null \
 && gosu postgres pg_ctl -D "$PGDATA" -o '-c listen_addresses=127.0.0.1 -k /tmp' -l /tmp/pg.log -w start \
 && gosu postgres createdb -h /tmp deployer \
 && DATABASE_URL=postgresql://postgres@127.0.0.1:5432/deployer node --input-type=module -e 'import { migrate } from "/app/migrate.js"; console.log(await migrate()); process.exit(0)' \
 && gosu postgres pg_ctl -D "$PGDATA" -w stop && rm /tmp/pg.log \
 && ln -s /opt/capsule/restart.mjs /usr/local/bin/capsule-restart
RUN git config --system --add safe.directory /app && git init -q -b main \
 && printf 'node_modules\n' >>.git/info/exclude && git add -A \
 && GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    git -c user.name=Build -c user.email=build@example.com commit -q -m "The deployment service, with Kysely"
EXPOSE 8080
CMD ["node","/opt/capsule/supervisor.mjs"]
