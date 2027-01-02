#!/bin/sh
# build.sh <bug>...: makes clean-<bug>:dev from the bug's own development image. See README.md.
# With KIND=prod it makes clean-<bug>:prod on production's base image: only to check the error and to write the log.
set -e
cd "$(dirname "$0")/../../.."
kind=${KIND:-dev}
for bug in "$@"; do
  old=$(node -p 'const b = JSON.parse(require("fs").readFileSync("infra/bench/bugs.json")).find((b) => b.bug === process.argv[1]); b.dev ?? b.image + ":dev"' "$bug")
  file=infra/bench/clean/$bug/Dockerfile
  [ -f "$file" ] || file=infra/bench/clean/small.Dockerfile
  case $bug-$kind in
    openpgp-dev) node=node:20.11.0-alpine3.19 ;;
    openpgp-prod) node=node:20.11.1-alpine3.19 ;;
    *) node=$(node -p 'try { JSON.parse(require("fs").readFileSync(`apps/bugs/${process.argv[1]}/bug.json`))[process.argv[2]].node ?? "" } catch { "" }' "$bug" "$kind") ;;
  esac
  docker build -q -f "$file" --build-arg OLD="$old" --build-arg BUG="$bug" ${node:+--build-arg NODE_IMAGE="$node"} -t "clean-$bug:$kind" .
  # The repository that an agent gets, as bench.mjs wants it.
  to=${BENCH_DIR:-$HOME/bugfork-bench}/bugs/$bug
  if [ "$kind" = dev ] && [ ! -e "$to/clean" ]; then
    docker run --rm --entrypoint git -v "$to:/out" "clean-$bug:dev" -c safe.directory='*' clone -q --no-hardlinks /app /out/clean
    git -C "$to/clean" remote remove origin
  fi
done
