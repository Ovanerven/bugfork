# Web-Check at the commit before the fix, on its own server.js. Build from the repo root, see build.sh.
FROM node:22.24.0-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*

FROM base AS build
RUN git init -q /src && cd /src && git remote add origin https://github.com/Lissy93/web-check \
 && git fetch -q --depth 1 origin 27f719078a33fd6391b4969d6697b01e7b9378bc && git checkout -q FETCH_HEAD
WORKDIR /src
RUN PUPPETEER_SKIP_DOWNLOAD=1 yarn install --frozen-lockfile --network-timeout 300000
# The hook goes into the package before the build, because the build bundles it.
COPY apps/bugs/web-check/hook.mjs /tmp/hook.mjs
RUN node /tmp/hook.mjs && npx astro build
# The browser and the build tools are not needed to serve the pages.
RUN rm -rf node_modules/chromium/lib node_modules/chrome-aws-lambda/bin node_modules/@cloudflare node_modules/typescript node_modules/@img node_modules/.cache \
 && mkdir /app && cp -a package.json LICENSE server.js api public dist node_modules /app/

FROM base
COPY --from=build /app /app
COPY --from=bugfork-replay /opt/capsule /opt/capsule
COPY apps/bugs/web-check/bug.mjs /opt/capsule/
RUN ln -s /opt/capsule/restart.mjs /usr/local/bin/capsule-restart && mkdir /captures
ENV NODE_ENV=production CAPSULE_COMMIT=27f7190 APP_IMAGE=bugfork-web-check:prod
WORKDIR /app
RUN git config --system --add safe.directory /app && git init -q -b main \
 && echo 'node_modules/' >>.git/info/exclude && git add -A \
 && GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    git -c user.name=Build -c user.email=build@example.com commit -q -m "Web-Check with the Bugfork hook"
EXPOSE 8080
CMD ["node","/opt/capsule/supervisor.mjs"]
