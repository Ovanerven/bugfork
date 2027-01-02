# The small services. Their web server stays, without the recording parts.
ARG OLD
ARG NODE_IMAGE
FROM ${OLD} AS app
ARG BUG
COPY infra/bench/clean/hooks.mjs infra/bench/clean/commit.sh /tmp/
RUN node /tmp/hooks.mjs $BUG && sh /tmp/commit.sh "The service, with its library"

FROM ${NODE_IMAGE}
RUN apk add --no-cache git tini
COPY --from=app /etc/service /etc/service
COPY --from=app /app /app
COPY infra/bench/clean/web /opt/web
WORKDIR /app
RUN git config --system --add safe.directory /app
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["node", "server.js"]
