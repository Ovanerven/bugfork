#!/bin/sh
# Production and development image of this bug. Extra arguments go to `docker build`.
set -e
cd "$(dirname "$0")/../../.."
build() {
  image=$1
  db=$2
  node=$3
  shift 3
  docker build -f apps/bugs/payload/Dockerfile -t "$image" --build-arg APP_IMAGE="$image" \
    --build-arg DB_BASE="$db" --build-arg NODE_BASE="$node" "$@" .
}
build bugfork-payload:3.72.0 \
  postgres:17.12-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8 \
  node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e "$@"
build bugfork-payload:3.72.0-dev \
  postgres:17.12-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325 \
  node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 "$@"
