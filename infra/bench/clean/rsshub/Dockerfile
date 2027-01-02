ARG OLD
FROM ${OLD} AS app
COPY apps/bugs/rsshub/integration.patch infra/bench/clean/commit.sh /tmp/
RUN git apply -R /tmp/integration.patch && rm lib/bugfork.ts && sh /tmp/commit.sh "RSSHub at f99e982c"

FROM node:24.15.0-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git tini && rm -rf /var/lib/apt/lists/*
COPY --from=app /app /app
WORKDIR /app
RUN git config --system --add safe.directory /app
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["node", "--max-http-header-size=32768", "--import", "tsx", "lib/index.ts"]
