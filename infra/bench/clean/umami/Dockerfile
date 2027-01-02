ARG OLD
# Bugfork's code is part of Umami's build, so the cleaned sources are built again.
FROM ${OLD} AS app
COPY infra/bench/clean/hooks.mjs infra/bench/clean/commit.sh /tmp/
RUN node /tmp/hooks.mjs umami && rm -rf node_modules/@capsule .next \
 && node node_modules/next/dist/bin/next build --turbo && rm -rf .next/cache/turbopack && sh /tmp/commit.sh "Umami 3.4.1" \
 && mkdir /out && mv /var/lib/capsule-pg /out/umami-pg && rm -f /out/umami-pg/postmaster.opts

FROM postgres:17.12-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git openssl tini && rm -rf /var/lib/apt/lists/*
COPY --from=app /usr/local/bin/node /usr/local/bin/node
ENV PGDATA=/var/lib/umami-pg NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 DISABLE_TELEMETRY=1 DISABLE_UPDATES=1 \
    APP_SECRET=development-only DATABASE_URL=postgresql://postgres@127.0.0.1:5432/umami PORT=8080
COPY --from=app /out/ /var/lib/
COPY --from=app /app /app
COPY infra/bench/clean/umami/start.sh /usr/local/bin/start-umami
WORKDIR /app
RUN git config --system --add safe.directory /app
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["start-umami"]
