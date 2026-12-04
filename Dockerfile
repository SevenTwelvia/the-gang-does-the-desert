# syntax=docker/dockerfile:1
# The Gang Does the Desert: one container serving the web app, the API and the live channel.
# Build: docker build --build-arg APP_VERSION=1.0.0 -t desert-gang .

ARG NODE_IMAGE=node:24-trixie-slim

# ---- Build the web app and the server bundle ----
FROM ${NODE_IMAGE} AS build
WORKDIR /src
# Package manifests first, so the dependency install is cached until they change.
COPY package.json package-lock.json .npmrc ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY shared/ shared/
COPY server/ server/
COPY web/ web/
RUN npm run build \
  # Source maps stay out of the image: the app's files are public to anyone who can reach it.
  && find web/dist -name '*.map' -delete

# ---- Only the server's own dependencies, with native modules (SQLCipher, Argon2) ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --workspace=@dg/server --no-audit --no-fund \
  && npm cache clean --force \
  # The server bundle already contains our own packages.
  && rm -rf node_modules/@dg \
  # SQLCipher ships its sources and binaries for every platform; keep this platform's binary.
  && cd node_modules/better-sqlite3-multiple-ciphers \
  && rm -rf deps src \
  && find prebuilds -type f ! -name "$(node -p "process.platform + '-' + process.arch").node" -delete

# ---- The app ----
FROM ${NODE_IMAGE}
# tini passes stop signals on and cleans up child processes (media jobs run as children later).
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini \
  && rm -rf /var/lib/apt/lists/*
ARG APP_VERSION=dev
ENV NODE_ENV=production \
  APP_VERSION=${APP_VERSION} \
  PORT=8080 \
  DATA_DIR=/data \
  KEYS_DIR=/keys
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /src/server/dist ./server/dist
COPY --from=build /src/web/dist ./web/dist
COPY deploy/desert-gang /usr/local/bin/desert-gang
# The app runs as TrueNAS's "apps" user (568) and can't change its own files; it writes only to
# /data (database and files) and /keys (the master key), which are mounted from the NAS.
RUN chmod 755 /usr/local/bin/desert-gang \
  && mkdir -p /data /keys \
  && chown 568:568 /data /keys \
  && chmod 700 /data /keys
USER 568:568
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--enable-source-maps", "server/dist/index.mjs"]
