ARG OLD
ARG NODE_IMAGE
FROM ${OLD} AS app
COPY infra/bench/clean/hooks.mjs infra/bench/clean/commit.sh /tmp/
RUN node /tmp/hooks.mjs openpgp && sh /tmp/commit.sh "Order webhook service"

FROM ${NODE_IMAGE}
RUN apk add --no-cache git tini
COPY --from=app /etc/orders /etc/orders
COPY --from=app /app /app
WORKDIR /app
RUN git config --system --add safe.directory /app
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["node", "server.js"]
