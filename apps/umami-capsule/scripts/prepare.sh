#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ ! -d upstream/.git ]; then
  git clone --depth 1 --branch v3.4.1 https://github.com/umami-software/umami.git upstream
fi
cd upstream
test "$(git rev-parse HEAD)" = 559e3c607c23d2c72d9bd4f6481bda428255323c
if ! git apply --reverse --check ../patches/capsule-sdk.patch 2>/dev/null; then
  git apply ../patches/capsule-sdk.patch
fi
git apply --check ../patches/upstream-fix.patch
