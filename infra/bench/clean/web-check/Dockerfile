ARG OLD
FROM ${OLD} AS app
COPY infra/bench/clean/hooks.mjs infra/bench/clean/commit.sh /tmp/
# The package has the same line as the app's build, in a folder outside git.
RUN node /tmp/hooks.mjs web-check && sed -i '/bugforkCapture/d' node_modules/@astrojs/node/dist/serve-app.js && sh /tmp/commit.sh "Web-Check"

FROM node:22.24.0-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git tini && rm -rf /var/lib/apt/lists/*
COPY --from=app /app /app
WORKDIR /app
RUN git config --system --add safe.directory /app
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["node", "server.js"]
