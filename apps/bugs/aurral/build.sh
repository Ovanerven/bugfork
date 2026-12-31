#!/bin/sh
# Builds both images. Extra arguments go to `docker build`. Needs the bugfork-replay image.
set -eu
cd "$(dirname "$0")/../../.."
docker build -f apps/bugs/aurral/Dockerfile --build-arg APP_TZ= -t bugfork-aurral:prod "$@" .
docker build -f apps/bugs/aurral/Dockerfile --build-arg APP_TZ=Etc/UTC -t bugfork-aurral:dev "$@" .
