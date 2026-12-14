FROM node:22-bookworm-slim AS builder

WORKDIR /build

COPY package.json package-lock.json tsconfig.json ./
RUN npm ci

COPY src ./src
RUN npm run build && find dist -name '*.spec.js*' -delete


FROM node:22-bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /build/dist ./dist

# The test phase has no network, and a repository suite can point COREPACK_HOME
# at an empty directory. Fill that directory from the releases prepared here
# before corepack tries to download them.
RUN mkdir -p /opt/corepack \
    && COREPACK_HOME=/opt/corepack corepack prepare yarn@1.22.22 --activate \
    && COREPACK_HOME=/opt/corepack corepack prepare yarn@4.5.0 --activate \
    && chmod -R a+rX /opt/corepack \
    && rm /usr/local/bin/corepack \
    && printf '%s\n' \
      '#!/bin/sh' \
      'if [ -n "$COREPACK_HOME" ] && [ -d /opt/corepack/v1 ]; then' \
      '  mkdir -p "$COREPACK_HOME"' \
      '  cp -R /opt/corepack/. "$COREPACK_HOME/"' \
      'fi' \
      'exec node /usr/local/lib/node_modules/corepack/dist/corepack.js "$@"' \
      > /usr/local/bin/corepack \
    && chmod 755 /usr/local/bin/corepack

# Docker seeds a fresh named volume from the image path it is mounted over,
# ownership included. Without this the non-root user cannot write to /workspace.
RUN mkdir -p /workspace && chown node:node /workspace

USER node
WORKDIR /workspace

ENTRYPOINT ["node", "/app/dist/main.js"]
