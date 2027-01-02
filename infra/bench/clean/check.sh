#!/bin/sh
# Looks for Bugfork in clean-<bug>:dev: files, paths, settings, the image's history and git. See README.md.
for bug in "$@"; do
  image=clean-$bug:dev
  echo "== $bug"
  docker image inspect "$image" --format '{{json .Config}}' | grep -ioE '[^",]*(capsule|bugfork|replay|fixture)[^",]*' | sed 's/^/config: /'
  docker history --no-trunc --format '{{.CreatedBy}}' "$image" | grep -iE 'capsule|bugfork|replay|fixture' | sed 's/^/history: /'
  docker run --rm --entrypoint sh "$image" -c '
    cd /app; git log --format="git: %an, %s"; git status --short | head -5
    find / \( -path /proc -o -path /sys \) -prune -o \( -iname "*capsule*" -o -iname "*bugfork*" \) -print 2>/dev/null | sed "s/^/path: /"
    # Words of the app and its packages stay. They are listed here so that a person can read them.
    grep -rliE "bugfork|capsule" /app /etc /opt /usr/local /usr/src /var /root /home /srv /tmp /captures 2>/dev/null | sed "s/^/inside: /"
    git grep -iE "bugfork|/opt/capsule|x-capsule" $(git rev-list --all) | head -5 | sed "s/^/GIT: /"'
done
