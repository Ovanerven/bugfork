# The database environment the capsule recreates. Default = production (Debian 13).
# Contrast build: --build-arg DB_BASE=postgres:17.12-bookworm (Debian 12, what a developer often runs).
ARG DB_BASE=postgres:17.12-trixie@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57
# The one image of the integration: PostgreSQL 17.12 on Debian 13, Node 22 and the Umami build.
# Run scripts/prepare.sh first, then from capsule/:
#   docker build -f apps/umami-capsule/Dockerfile -t capsule-umami:3.4.1 .
# For an amd64 host:
#   docker buildx build --platform linux/amd64 -f apps/umami-capsule/Dockerfile -t <registry>/capsule-umami:3.4.1 --push .
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 DATABASE_URL=postgresql://postgres@127.0.0.1:5432/umami
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@12.3.4
COPY apps/umami-capsule/upstream/package.json apps/umami-capsule/upstream/pnpm-*.yaml ./
COPY apps/umami-capsule/upstream/packages/api-client/package.json packages/api-client/
COPY apps/umami-capsule/upstream/packages/mcp/package.json packages/mcp/
COPY apps/umami-capsule/upstream/packages/mcp/bin packages/mcp/bin/
# Install the upstream lockfile unchanged. The unpublished local SDK is installed separately.
RUN node -e "const fs=require('fs'),p=require('./package.json');delete p.dependencies['@bugfork/sdk'];fs.writeFileSync('package.json',JSON.stringify(p))" \
 && printf '\nstrictDepBuilds: false\n' >> pnpm-workspace.yaml \
 && pnpm install --frozen-lockfile

FROM deps AS builder
COPY apps/umami-capsule/upstream/ ./
RUN node_modules/.bin/prisma generate && node scripts/build-prisma-client.js \
 && node_modules/.bin/rollup -c rollup.tracker.config.js && node_modules/.bin/rollup -c rollup.recorder.config.js \
 && (cd packages/api-client && ../../node_modules/.bin/tsup) && (cd packages/mcp && ../../node_modules/.bin/tsup)
RUN npm install --prefix /sdk-deps --no-audit --no-fund ulid@3.0.2
COPY packages/sdk/src bugfork-sdk/src/
COPY packages/sdk/package.json bugfork-sdk/
COPY packages/contract/src bugfork-sdk/node_modules/@bugfork/contract/src/
COPY packages/contract/package.json bugfork-sdk/node_modules/@bugfork/contract/
RUN mkdir -p node_modules/@bugfork && ln -s ../../bugfork-sdk node_modules/@bugfork/sdk \
 && cp -r /sdk-deps/node_modules/ulid bugfork-sdk/node_modules/
RUN node_modules/.bin/next build --turbo

FROM ${DB_BASE}
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git openssl && rm -rf /var/lib/apt/lists/*
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
# Not the base image's PGDATA: that path is a VOLUME, so nothing written to it at build time is kept.
ENV PGBIN=/usr/lib/postgresql/17/bin PGDATA=/var/lib/capsule-pg \
    NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 DISABLE_TELEMETRY=1 DISABLE_UPDATES=1 \
    APP_SECRET=capsule-replay-not-a-secret CAPSULE_COMMIT=559e3c607c23d2c72d9bd4f6481bda428255323c \
    DATABASE_URL=postgresql://postgres@127.0.0.1:5432/umami
COPY --from=builder /app /app
COPY apps/umami-capsule/upstream/prisma/migrations /tmp/migrations
COPY apps/umami-capsule/runtime/ /opt/capsule/
RUN mkdir -p "$PGDATA" /var/log/capsule /var/lib/capsule /captures && chown postgres:postgres "$PGDATA" \
 && su postgres -c "$PGBIN/initdb -D $PGDATA --auth=trust" \
 && su postgres -c "$PGBIN/pg_ctl -D $PGDATA -o '-c listen_addresses=127.0.0.1 -k /tmp' -l /tmp/pg.log -w start" \
 && su postgres -c "createdb -h /tmp umami" \
 && for m in /tmp/migrations/*/migration.sql; do psql -X -q -v ON_ERROR_STOP=1 -h /tmp -U postgres -d umami -f "$m" || exit 1; done \
 && su postgres -c "$PGBIN/pg_ctl -D $PGDATA -w stop" && rm -rf /tmp/migrations /tmp/pg.log \
 && ln -s /opt/capsule/restart.sh /usr/local/bin/capsule-restart \
 && ln -s /opt/capsule/app.sh /usr/local/bin/capsule-app
WORKDIR /app
# /app is its own repository with one commit, so `git diff` shows exactly what was patched in a fork.
RUN git config --system --add safe.directory /app && git init -q -b main \
 && printf 'bugfork-sdk/node_modules/\n' >>.git/info/exclude && git add -A \
 && GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    git -c user.name="Bugfork Build" -c user.email=build@example.com commit -q -m "Umami 3.4.1 with the Bugfork hook" \
 && . /opt/capsule/common.sh && src_hash >"$STAMP"
EXPOSE 8080
ENTRYPOINT ["/opt/capsule/entrypoint.sh"]
