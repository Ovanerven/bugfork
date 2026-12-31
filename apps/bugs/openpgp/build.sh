#!/bin/sh
# Builds the production and the development image. Extra arguments go to docker build.
set -e
cd "$(dirname "$0")/../../.."
docker build -f apps/bugs/openpgp/Dockerfile -t bugfork-openpgp:prod "$@" .
docker build -f apps/bugs/openpgp/Dockerfile --build-arg NODE_IMAGE=node:20.11.0-alpine3.19 -t bugfork-openpgp:dev "$@" .
