#!/bin/sh
# Production and development image of this bug. Extra arguments go to `docker build`.
set -e
cd "$(dirname "$0")/../../.."
docker build -f apps/bugs/kysely-migrations/Dockerfile -t bugfork-kysely-migrations:prod "$@" .
docker build -f apps/bugs/kysely-migrations/Dockerfile -t bugfork-kysely-migrations:dev --build-arg APP_IMAGE=bugfork-kysely-migrations:dev \
  --build-arg DB_BASE=postgres:17.12-alpine --build-arg NODE_BASE=node:22.24.0-alpine "$@" .
