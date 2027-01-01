# Umami's build takes a font from Google and keeps it for 24 hours. A fork has no network, so after a day it can no longer
# rebuild the app. This builds the same sources again, and that renews the font. Nothing else in the image changes. On the host:
#   docker build -t localhost:5000/bugs/bench-umami:<day> --build-arg BASE=capsule-umami:3.4.1 - < infra/bench/umami.Dockerfile
ARG BASE
FROM ${BASE}
RUN cd /app && node node_modules/next/dist/bin/next build --turbo && test -z "$(git status --porcelain)"
