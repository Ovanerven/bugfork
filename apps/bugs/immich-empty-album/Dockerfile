# The published Immich 1.125.3 image, with its database and Redis inside. Build from the repo root, see build.sh.
FROM ghcr.io/immich-app/immich-server:v1.125.3
# Debian packages from the day the image was made: newer ones do not fit its C library.
RUN sed -i 's|^URIs: http://deb.debian.org/|URIs: http://snapshot.debian.org/archive/|; s|^Suites:|Check-Valid-Until: no\n&|' /etc/apt/sources.list.d/debian.sources \
 && sed -i 's|/debian\(-security\)\?$|&/20250113T000000Z|' /etc/apt/sources.list.d/debian.sources \
 && apt-get update && apt-get install -y --no-install-recommends git gosu redis-server locales=2.40-5 libc-l10n=2.40-5 postgresql-17 \
    "postgresql-17-pgvector=0.8.7-*" && rm -rf /var/lib/apt/lists/*
COPY --from=bugfork-replay /opt/capsule /opt/capsule
COPY apps/bugs/immich-empty-album/bug.mjs apps/bugs/immich-empty-album/capture.cjs /opt/capsule/
ENV PATH=/usr/lib/postgresql/17/bin:$PATH PGDATA=/var/lib/capsule-pg NODE_ENV=production CAPSULE_COMMIT=72a55c1 APP_IMAGE=bugfork-immich-empty-album:prod \
    IMMICH_WORKERS_INCLUDE=api IMMICH_MEDIA_LOCATION=/var/lib/immich DB_HOSTNAME=127.0.0.1 DB_VECTOR_EXTENSION=pgvector REDIS_HOSTNAME=127.0.0.1
# Tracked by git: Immich's own compiled code, so a fork can patch it.
RUN ln -s /usr/src/app /app && ln -s /opt/capsule/restart.mjs /usr/local/bin/capsule-restart \
 && mkdir -p "$PGDATA" "$IMMICH_MEDIA_LOCATION" /captures && chown postgres:postgres "$PGDATA" \
 && sed -i 's|^    catch(error, host) {|&\n        require("/opt/capsule/capture.cjs")(error, host.switchToHttp().getRequest());|' dist/middleware/global-exception.filter.js \
 && sed -i 's|^            (0, logger_1.logGlobalError)(this.logger, error);|&\n            require("/opt/capsule/capture.cjs")(error, context.switchToHttp().getRequest());|' dist/middleware/error.interceptor.js \
 && grep -q capture.cjs dist/middleware/global-exception.filter.js && grep -q capture.cjs dist/middleware/error.interceptor.js \
 && git config --system --add safe.directory '*' && git init -q -b main && printf 'node_modules\nupload\n' >>.git/info/exclude && git add -A \
 && GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    git -c user.name=Build -c user.email=build@example.com commit -q -m "Immich 1.125.3 with the Bugfork hook"
# The first start creates Immich's tables.
RUN gosu postgres initdb -D "$PGDATA" --auth=trust --encoding UTF8 >/dev/null && node /opt/capsule/bug.mjs --first-start
WORKDIR /app
EXPOSE 8080
ENTRYPOINT []
HEALTHCHECK NONE
CMD ["node","/opt/capsule/supervisor.mjs"]
