# What every app in apps/bugs shares, at /opt/capsule. Build from the repo root:
#   docker build -f apps/bugs/shared/Dockerfile -t bugfork-replay .
FROM node:22-alpine AS build
WORKDIR /w
RUN npm init -y >/dev/null && npm install --no-audit --no-fund ulid@3.0.2 esbuild@0.25.12
COPY packages/sdk/package.json node_modules/@bugfork/sdk/
COPY packages/sdk/src node_modules/@bugfork/sdk/src/
COPY packages/contract/package.json node_modules/@bugfork/contract/
COPY packages/contract/src node_modules/@bugfork/contract/src/
COPY apps/bugs/shared/ /out/
RUN cp /out/hook.ts . && node_modules/.bin/esbuild hook.ts --bundle --platform=node --format=esm --target=node20 --outfile=/out/hook.mjs \
 && rm /out/hook.ts /out/Dockerfile /out/e2e.ts && chmod +x /out/restart.mjs

FROM scratch
COPY --from=build /out/ /opt/capsule/
