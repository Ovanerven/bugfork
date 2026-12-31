# Single image: Node 22 + PostgreSQL + the app. Build from the repo root:
#   docker build -f apps/ledgerly/Dockerfile -t ledgerly --build-arg APP_COMMIT=$(git rev-parse HEAD) .
#
# /app is its own git repository (one commit made during the build), so `git diff` in a
# running machine shows exactly what has been patched.
# Restart the app after editing code:  ledgerly-restart   (BUGFORK_RESTART_CMD)
# App log: /var/log/ledgerly.log. In replay mode a crashing app does not stop the machine.
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql git curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV PGBIN=/usr/lib/postgresql/15/bin PGDATA=/var/lib/postgresql/data
RUN mkdir -p "$PGDATA" && chown postgres:postgres "$PGDATA" \
  && su postgres -c "$PGBIN/initdb -D $PGDATA --auth=trust" \
  && su postgres -c "$PGBIN/pg_ctl -D $PGDATA -o '-c listen_addresses=127.0.0.1 -k /tmp' -l /tmp/pg.log -w start" \
  && su postgres -c "createdb -h /tmp ledgerly" \
  && su postgres -c "$PGBIN/pg_ctl -D $PGDATA -w stop"

# Dependencies. The @bugfork/* workspace packages are not on a registry, so they are
# taken out of the manifest here and copied into node_modules below. npm 11, because the
# npm 10.9.9 in this image crashes on this install ("reading 'edgesOut'").
WORKDIR /tmp/deps
COPY apps/ledgerly/package.json .
RUN node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("package.json"));for(const k of Object.keys(p.dependencies))if(k.startsWith("@bugfork/"))delete p.dependencies[k];fs.writeFileSync("package.json",JSON.stringify(p))' \
  && npx -y npm@11 install --no-audit --no-fund \
  && mkdir -p /app && mv node_modules /app/node_modules

WORKDIR /app
COPY apps/ledgerly/ /app/
COPY packages/contract /app/node_modules/@bugfork/contract
COPY packages/sdk/package.json /app/node_modules/@bugfork/sdk/package.json
COPY packages/sdk/src /app/node_modules/@bugfork/sdk/src

COPY apps/ledgerly/scripts/entrypoint.sh /usr/local/bin/ledgerly-entrypoint
COPY apps/ledgerly/scripts/restart.sh /usr/local/bin/ledgerly-restart
RUN chmod +x /usr/local/bin/ledgerly-* && rm -rf /app/scripts /tmp/deps \
  && git init -q -b main \
  && git add -A \
  && GIT_AUTHOR_DATE="2026-01-01T00:00:00Z" GIT_COMMITTER_DATE="2026-01-01T00:00:00Z" \
     git -c user.name="Ledgerly Build" -c user.email="build@example.com" commit -q -m "Ledgerly production build"

# Commit of the source repository, reported in bundles and /__capsule/health.
# Falls back to the HEAD of /app when not given.
ARG APP_COMMIT=""
ENV CAPSULE_COMMIT=$APP_COMMIT PORT=8080
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/ledgerly-entrypoint"]
