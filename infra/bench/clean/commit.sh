#!/bin/sh
# Inside a build: the app's folder becomes a new repository with one commit, as it was before. $1: the message.
set -e
cd /app
ignore=$(grep -v -e '^#' -e sdk .git/info/exclude || true)
rm -rf .git
git init -q -b main
echo "$ignore" >>.git/info/exclude
git add -A
GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
  git -c user.name=Build -c user.email=build@example.com commit -q -m "$1"
