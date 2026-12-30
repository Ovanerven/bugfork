LOG=/var/log/capsule/umami.log
PIDFILE=/tmp/capsule-umami.pid
RESTART=/tmp/capsule-umami.restart
STAMP=/var/lib/capsule/src.sha1
src_hash() {
  (cd /app && find src next.config.ts package.json -type f -print0 | LC_ALL=C sort -z | xargs -0 sha1sum | sha1sum)
}
