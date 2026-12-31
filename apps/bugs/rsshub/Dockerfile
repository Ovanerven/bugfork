# RSSHub at f99e982c with the Bugfork hook. Build from the repo root with build.sh.
FROM node:24.15.0-bookworm-slim@sha256:4e6b70dd6cbfc88c8157ba19aa3d9f9cce6ba4703576d55459e45efcbc9c5f5d AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*

FROM base AS build
ENV PUPPETEER_SKIP_DOWNLOAD=true PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=true
RUN npm install -g pnpm@10.34.5
WORKDIR /app
RUN git init -q && git fetch -q --depth=1 https://github.com/DIYgod/RSSHub f99e982c82441a194582533574affdfbde6e32f0 \
 && git checkout -q FETCH_HEAD && rm -rf .git
# The route list needs the development tools once. The image keeps production dependencies only.
# Upstream bundles node-network-devtools, a development dependency which the sources import. It is installed
# with the production dependencies, then the manifest and lockfile are put back.
RUN pnpm install --frozen-lockfile --ignore-scripts && pnpm build:routes \
 && cp package.json pnpm-lock.yaml /tmp/ && rm -rf node_modules \
 && node -e "const fs=require('fs'),p=require('./package.json'),n='node-network-devtools';p.dependencies[n]=p.devDependencies[n];delete p.devDependencies[n];fs.writeFileSync('package.json',JSON.stringify(p))" \
 && pnpm install --prod --no-frozen-lockfile --ignore-scripts && cp /tmp/package.json /tmp/pnpm-lock.yaml .
COPY apps/bugs/rsshub/bugfork.ts lib/bugfork.ts
COPY apps/bugs/rsshub/integration.patch /tmp/
RUN git apply /tmp/integration.patch

FROM base
COPY --from=build /app /app
COPY --from=bugfork-replay /opt/capsule /opt/capsule
COPY apps/bugs/rsshub/bug.mjs /opt/capsule/bug.mjs
RUN ln -s /opt/capsule/restart.mjs /usr/local/bin/capsule-restart && mkdir /captures
WORKDIR /app
RUN git config --system --add safe.directory /app && git init -q -b main \
 && printf 'node_modules/\n' >>.git/info/exclude && git add -A \
 && GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    git -c user.name="Bugfork Build" -c user.email=build@example.com commit -q -m "RSSHub at f99e982c with the Bugfork hook" \
 && git status --porcelain
ENV CAPSULE_COMMIT=f99e982c APP_IMAGE=capsule-rsshub:f99e982c
EXPOSE 8080
CMD ["node","/opt/capsule/supervisor.mjs"]
