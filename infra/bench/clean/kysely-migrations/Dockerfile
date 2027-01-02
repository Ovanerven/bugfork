ARG OLD
FROM ${OLD} AS app
COPY infra/bench/clean/hooks.mjs infra/bench/clean/commit.sh /tmp/
RUN node /tmp/hooks.mjs kysely-migrations && sh /tmp/commit.sh "The deployment service, with Kysely" \
 && mkdir /out && mv /var/lib/capsule-pg /out/deployer-pg && rm -f /out/deployer-pg/postmaster.opts

FROM postgres:17.12-alpine
RUN apk add --no-cache git libstdc++ tini
COPY --from=app /usr/local/bin/node /usr/local/bin/node
ENV PGDATA=/var/lib/deployer-pg NODE_ENV=production PORT=8080 \
    DATABASE_URL=postgresql://postgres@127.0.0.1:5432/deployer
COPY --from=app /out/ /var/lib/
COPY --from=app /app /app
COPY infra/bench/clean/web /opt/web
COPY infra/bench/clean/kysely-migrations/start.sh /usr/local/bin/start-deployer
WORKDIR /app
RUN git config --system --add safe.directory /app
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["start-deployer"]
