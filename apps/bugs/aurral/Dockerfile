# Build from the repo root, see build.sh.
FROM node:26.15.1-trixie-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b AS base
RUN --mount=type=tmpfs,target=/var/lib/apt/lists \
    apt-get update && apt-get install -y --no-install-recommends ca-certificates git

FROM base AS build
RUN npm install -g --no-audit --no-fund pnpm@12.24.0
RUN git clone -q -c advice.detachedHead=false --depth 1 --branch v3.4.1 https://github.com/lklynet/aurral /src \
 && test "$(git -C /src rev-parse HEAD)" = 8720773e631de34cfe9f7ae013af478bb2803e07
WORKDIR /src
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter aurral --filter aurral-backend \
 && mkdir /app && cp -a package.json LICENSE backend lib node_modules /app/

FROM base
COPY --from=build /app /app
COPY --from=bugfork-replay /opt/capsule /opt/capsule
COPY apps/bugs/aurral/bug.mjs /opt/capsule/
COPY apps/bugs/aurral/bugfork.ts /app/backend/
RUN ln -s /opt/capsule/restart.mjs /usr/local/bin/capsule-restart && mkdir /captures
WORKDIR /app
RUN --mount=type=bind,source=apps/bugs/aurral/capture.patch,target=/tmp/capture.patch \
    git apply /tmp/capture.patch \
 && git config --system --add safe.directory /app && git init -q -b main \
 && echo 'node_modules/' >> .git/info/exclude && git add -A \
 && GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    git -c user.name="Bugfork Build" -c user.email=build@example.com commit -q -m "Aurral 3.4.1 backend with the Bugfork hook"
ARG APP_TZ=Etc/UTC
ENV TZ=${APP_TZ} NODE_ENV=production AURRAL_DATA_DIR=/var/lib/aurral CAPSULE_COMMIT=8720773
EXPOSE 8080
CMD ["node","/opt/capsule/supervisor.mjs"]
