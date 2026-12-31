# Production by default. Development: --build-arg NODE_IMAGE=node:20.11.0-alpine3.19
ARG NODE_IMAGE=node:20.11.1-alpine3.19

# The same stage for both images, so the build cache gives them the same throwaway key.
FROM node:20.11.1-alpine3.19 AS build
WORKDIR /app
COPY apps/bugs/openpgp/app/ ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
# openpgp moves into a tracked folder, with only its readable build, and node_modules links to it.
RUN mkdir -p packages/openpgp/dist/node \
 && cp node_modules/openpgp/LICENSE packages/openpgp/ \
 && cp node_modules/openpgp/dist/node/openpgp.js packages/openpgp/dist/node/ \
 && node -e 'const {name,version,license,dependencies}=require("./node_modules/openpgp/package.json");require("fs").writeFileSync("packages/openpgp/package.json",JSON.stringify({name,version,license,main:"dist/node/openpgp.js",dependencies},null,2)+"\n")' \
 && rm -rf node_modules/openpgp && ln -s ../packages/openpgp node_modules/openpgp
COPY apps/bugs/openpgp/keys.js /tmp/keys.js
RUN node /tmp/keys.js

FROM ${NODE_IMAGE}
ARG NODE_IMAGE
RUN apk add --no-cache git
COPY --from=build /app /app
COPY --from=build /etc/orders /etc/orders
COPY --from=bugfork-replay /opt/capsule /opt/capsule
COPY apps/bugs/openpgp/bug.mjs /opt/capsule/bug.mjs
# openpgp v5.11.0
ENV NODE_ENV=production APP_IMAGE=${NODE_IMAGE} CAPSULE_COMMIT=7003d19
RUN ln -s /opt/capsule/restart.mjs /usr/local/bin/capsule-restart && mkdir /captures
WORKDIR /app
RUN git config --system --add safe.directory /app && git init -q -b main \
 && echo 'node_modules/' >>.git/info/exclude && git add -A \
 && GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    git -c user.name=Build -c user.email=build@example.com commit -q -m "Order webhook service"
EXPOSE 8080
CMD ["node", "/opt/capsule/supervisor.mjs"]
