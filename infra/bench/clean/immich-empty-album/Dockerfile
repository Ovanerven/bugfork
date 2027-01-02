ARG OLD
FROM ${OLD} AS app
COPY infra/bench/clean/hooks.mjs infra/bench/clean/commit.sh /tmp/
RUN node /tmp/hooks.mjs immich-empty-album && sh /tmp/commit.sh "Immich 1.125.3" \
 && mkdir /out /out/lib && mv /var/lib/capsule-pg /out/lib/immich-pg && rm -f /out/lib/immich-pg/postmaster.opts && mv /var/lib/immich /out/lib/immich \
 && mkdir -p /out/app/dist/middleware && mv .git /out/app/ \
 && cp dist/middleware/error.interceptor.js dist/middleware/global-exception.filter.js /out/app/dist/middleware/

FROM ghcr.io/immich-app/immich-server:v1.125.3
# Debian packages from the day the image was made: newer ones do not fit its C library.
RUN sed -i 's|^URIs: http://deb.debian.org/|URIs: http://snapshot.debian.org/archive/|; s|^Suites:|Check-Valid-Until: no\n&|' /etc/apt/sources.list.d/debian.sources \
 && sed -i 's|/debian\(-security\)\?$|&/20250113T000000Z|' /etc/apt/sources.list.d/debian.sources \
 && apt-get update && apt-get install -y --no-install-recommends git gosu redis-server tini locales=2.40-5 libc-l10n=2.40-5 postgresql-17 \
    "postgresql-17-pgvector=0.8.7-*" && rm -rf /var/lib/apt/lists/*
ENV PATH=/usr/lib/postgresql/17/bin:$PATH PGDATA=/var/lib/immich-pg NODE_ENV=production \
    IMMICH_WORKERS_INCLUDE=api IMMICH_MEDIA_LOCATION=/var/lib/immich IMMICH_PORT=8080 DB_HOSTNAME=127.0.0.1 DB_VECTOR_EXTENSION=pgvector REDIS_HOSTNAME=127.0.0.1
COPY --from=app /out/lib/ /var/lib/
COPY --from=app /out/app/ /usr/src/app/
COPY infra/bench/clean/immich-empty-album/start.sh /usr/local/bin/start-immich
RUN ln -s /usr/src/app /app && git config --system --add safe.directory '*'
WORKDIR /app
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
HEALTHCHECK NONE
CMD ["start-immich"]
