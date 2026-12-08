# syntax=docker/dockerfile:1
#
# Hardened image:
#  - runtime is distroless (no shell, no package manager, no coreutils), non-root uid 65532
#  - base images pinned by digest (kept current by Dependabot)
#  - app files owned by root and not writable by the runtime user; only /data is writable
#  - tests run in the build stage, so a broken build never produces an image
#  - Node permission model restricts filesystem access and blocks child processes,
#    worker threads, native addons and WASI; eval/new Function and __proto__ are disabled

FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS build
WORKDIR /src
COPY package.json ./
COPY src ./src
COPY test ./test
RUN npm test \
 && mkdir -p /out/app /out/data \
 && cp -r package.json src /out/app/ \
 && chmod -R a-w,a+rX /out/app \
 && chown 65532:65532 /out/data && chmod 700 /out/data

FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:675c532423b908f9e56f9d60a4e62309b63cd2a3175acb90a46b96f7ee68e121
LABEL org.opencontainers.image.title="jira-gitlab-bridge" \
      org.opencontainers.image.description="Outbound-only bridge that syncs GitLab activity to Jira Cloud" \
      org.opencontainers.image.source="https://github.com/tomaskovacik/jira-gitlab-bridge" \
      org.opencontainers.image.licenses="GPL-3.0-or-later"

COPY --from=build --chown=0:0 /out/app /app
COPY --from=build --chown=65532:65532 /out/data /data

WORKDIR /app
USER 65532:65532
ENV NODE_ENV=production \
    PORT=8080 \
    STATE_FILE=/data/state.json
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "/app/src/healthcheck.js"]

# Entrypoint of the distroless image is /nodejs/bin/node.
# Readable paths: app code, state, mounted secrets and TLS certs. Writable: state only.
CMD ["--permission", \
     "--allow-fs-read=/app/", \
     "--allow-fs-read=/data/", \
     "--allow-fs-write=/data/", \
     "--allow-fs-read=/run/secrets/", \
     "--allow-fs-read=/certs/", \
     "--disallow-code-generation-from-strings", \
     "--disable-proto=throw", \
     "--max-old-space-size=128", \
     "/app/src/server.js"]
