#!/bin/sh
# Production's error, with the original (A) and the cleaned image (B): a limit on the address space refuses the large buffer.
run() { # name, image, limit in KB, command...
  name=$1 image=$2 limit=$3; shift 3
  docker run -d --name "$name" -p 127.0.0.1::8080 --entrypoint sh "$image" -c "ulimit -v $limit; exec \"\$@\"" sh "$@" >/dev/null
  url=http://$(docker port "$name" 8080)
  for i in $(seq 50); do curl -sf -m 2 -o /dev/null "$url/healthz" && break; sleep .5; done
  echo "$name: $(node apps/bugs/rsshub/trigger.mjs "$url" 2>&1 | grep -m1 -E 'GET|TypeError')"
  docker rm -fv "$name" >/dev/null
}
for gb in ${*:-14 18 22 26 30}; do
  run "check-a-$gb" capsule-rsshub:f99e982c $((gb * 1000000)) node /opt/capsule/supervisor.mjs &
  run "check-b-$gb" clean-rsshub:dev $((gb * 1000000)) node --max-http-header-size=32768 --import tsx lib/index.ts &
  wait
done
