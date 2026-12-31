# One small service around a real library or Node bug. Built by build.mjs, from the repo root.
ARG NODE_IMAGE
FROM node:24.16.0-alpine AS deps
ARG BUG
ARG TRACK=""
RUN apk add --no-cache openssl
WORKDIR /app
COPY apps/bugs/${BUG}/app/ ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --ignore-scripts --no-audit --no-fund; fi
# The library with the bug moves to a tracked folder, so a fork can patch it.
RUN for p in $TRACK; do mkdir -p "packages/$(dirname $p)" && mv "node_modules/$p" "packages/$p" \
 && ln -s "/app/packages/$p" "node_modules/$p" && find "packages/$p" \( -name '*.map' -o -name '*.d.ts' \) -type f -delete; done
RUN mkdir -p /etc/service && if [ -f setup.sh ]; then sh setup.sh && rm setup.sh; fi

FROM ${NODE_IMAGE}
ARG BUG
ARG APP_IMAGE
ARG COMMIT
ARG APP_ENV="{}"
RUN apk add --no-cache git
COPY --from=deps /app /app
COPY --from=deps /etc/service /etc/service
COPY --from=bugfork-replay /opt/capsule /opt/capsule
RUN mv /opt/capsule/small.mjs /opt/capsule/bug.mjs && printf '%s' "$APP_ENV" >/opt/capsule/env.json \
 && ln -s /opt/capsule/restart.mjs /usr/local/bin/capsule-restart && mkdir /captures
ENV NODE_ENV=production APP_IMAGE=${APP_IMAGE} CAPSULE_COMMIT=${COMMIT}
WORKDIR /app
RUN git config --system --add safe.directory /app && git init -q -b main \
 && echo 'node_modules' >>.git/info/exclude && git add -A \
 && GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    git -c user.name=Build -c user.email=build@example.com commit -q -m "The service, with its library"
EXPOSE 8080
CMD ["node", "/opt/capsule/supervisor.mjs"]
