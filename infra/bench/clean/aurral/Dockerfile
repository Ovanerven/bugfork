ARG OLD
FROM ${OLD} AS app
COPY apps/bugs/aurral/capture.patch infra/bench/clean/commit.sh /tmp/
RUN git apply -R /tmp/capture.patch && rm backend/bugfork.ts && sh /tmp/commit.sh "Aurral 3.4.1 backend"

FROM node:26.15.1-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git tini && rm -rf /var/lib/apt/lists/*
COPY --from=app /app /app
WORKDIR /app
RUN git config --system --add safe.directory /app
ENV TZ=Etc/UTC NODE_ENV=production AURRAL_DATA_DIR=/var/lib/aurral PORT=8080
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["node", "--max-semi-space-size=4", "--optimize-for-size", "backend/server.ts"]
