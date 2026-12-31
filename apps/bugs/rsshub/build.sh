#!/bin/sh
# One image for production and development; only the machine's RAM differs. "$@" goes to docker build.
set -e
cd "$(dirname "$0")/../../.."
docker build -f apps/bugs/rsshub/Dockerfile -t capsule-rsshub:f99e982c "$@" .
