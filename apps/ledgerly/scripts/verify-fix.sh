#!/usr/bin/env bash
# Applies fix.patch to a temporary copy of the app and runs the tests there.
set -euo pipefail
app="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

mkdir -p "$tmp/app"
cp -R "$app/src" "$app/test" "$app/package.json" "$app/tsconfig.json" "$tmp/app/"
patch -p1 -d "$tmp/app" < "$app/fix.patch"

# Make the installed dependencies visible from the copy.
dir="$app"
while [[ ! -d "$dir/node_modules/hono" && "$dir" != / ]]; do dir="$(dirname "$dir")"; done
ln -s "$dir/node_modules" "$tmp/node_modules"

cd "$tmp/app"
EXPECT_FIXED=1 node "$tmp/node_modules/vitest/vitest.mjs" run --root "$tmp/app"
