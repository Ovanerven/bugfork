ARG OLD
FROM ${OLD} AS app
COPY infra/bench/clean/commit.sh /tmp/
COPY infra/bench/clean/payload/config.mjs infra/bench/clean/payload/server.mjs /app/
RUN rm bugfork.mjs && sh /tmp/commit.sh "Task board on Payload 3.72.0" \
 && mkdir /out && mv /var/lib/capsule-pg /out/taskboard-pg && rm -f /out/taskboard-pg/postmaster.opts

FROM postgres:17.12-alpine
RUN apk add --no-cache git libstdc++ tini
COPY --from=app /usr/local/bin/node /usr/local/bin/node
ENV PGDATA=/var/lib/taskboard-pg NODE_ENV=production PAYLOAD_SECRET=development-only PORT=8080 \
    DATABASE_URL=postgresql://postgres@127.0.0.1:5432/taskboard
COPY --from=app /out/ /var/lib/
COPY --from=app /app /app
COPY infra/bench/clean/payload/start.sh /usr/local/bin/start-taskboard
WORKDIR /app
RUN git config --system --add safe.directory /app
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["start-taskboard"]
