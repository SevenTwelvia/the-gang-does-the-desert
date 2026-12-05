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

# ---- whisper.cpp's whisper-cli, for voice-note transcripts (built on the same Debian) ----
FROM ${NODE_IMAGE} AS whisper
ARG WHISPER_CPP_VERSION=v1.9.6
RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /whisper
# A static whisper-cli for any x86-64 with AVX2 (no -march=native: the NAS isn't the builder),
# without OpenMP, so the binary needs nothing beyond what the app's image already has.
RUN git clone --depth 1 --branch "${WHISPER_CPP_VERSION}" https://github.com/ggml-org/whisper.cpp.git src \
  && cmake -S src -B build -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_SHARED_LIBS=OFF \
    -DGGML_NATIVE=OFF -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON \
    -DGGML_OPENMP=OFF \
    -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_SERVER=OFF \
    -DWHISPER_SDL2=OFF -DWHISPER_CURL=OFF \
  && cmake --build build --config Release --target whisper-cli -j "$(nproc)" \
  && install -m 755 build/bin/whisper-cli /whisper/whisper-cli \
  && /whisper/whisper-cli --help > /dev/null

# ---- The English small.en model (466 MB), checked against whisper.cpp's published SHA-1 ----
FROM ${NODE_IMAGE} AS whisper-model
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
# From whisper.cpp's models/README.md at the version above.
ARG WHISPER_MODEL_SHA1=db8a495a91d927739e50b3fc1cc4c6b8f6c2d022
RUN curl -fsSL --retry 5 -o /ggml-small.en.bin \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin \
  && echo "${WHISPER_MODEL_SHA1}  /ggml-small.en.bin" | sha1sum -c - \
  && [ "$(stat -c %s /ggml-small.en.bin)" -gt 400000000 ]

# ---- The media user's helper (sandbox/media-sandbox.c), built on the same Debian ----
FROM ${NODE_IMAGE} AS sandbox
RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential \
  && rm -rf /var/lib/apt/lists/*
COPY sandbox/media-sandbox.c /src/media-sandbox.c
RUN cc -Wall -Wextra -O2 -D_FORTIFY_SOURCE=2 -fstack-protector-strong -fPIE -pie \
    -Wl,-z,relro,-z,now -o /media-sandbox /src/media-sandbox.c

# ---- The app ----
FROM ${NODE_IMAGE}
# tini passes stop signals on and cleans up child processes (the media jobs run ffmpeg,
# whisper-cli and the vips tools as children); ffmpeg converts videos and voice notes; libvips'
# tools (with libheif's HEIC and AVIF decoders) make Media's photo copies.
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini ffmpeg libvips-tools \
    libheif-plugin-libde265 libheif-plugin-dav1d \
  && rm -rf /var/lib/apt/lists/*
COPY --from=whisper /whisper/whisper-cli /opt/whisper/whisper-cli
COPY --from=whisper-model /ggml-small.en.bin /opt/whisper/ggml-small.en.bin
# The media user (569): ffmpeg, Whisper and the vips tools run as it, through the setuid helper,
# so they can't read the app's keys, database or files (requirements §13). The helper is the
# image's only setuid program: every other setuid or setgid bit is removed. It can only lower
# privileges. (The root filesystem must stay read-only, read_only: true in the YAML, or the
# media user could replace its own helper.)
COPY --from=sandbox /media-sandbox /opt/sandbox/media-sandbox
RUN groupadd --system --gid 569 media \
  && useradd --system --uid 569 --gid 569 --no-create-home --home-dir /nonexistent \
    --shell /usr/sbin/nologin media \
  && chown root:root /opt/sandbox \
  && chmod 755 /opt/sandbox \
  && chown 569:569 /opt/sandbox/media-sandbox \
  && chmod 6755 /opt/sandbox/media-sandbox \
  && find / -xdev -perm /6000 -type f ! -path /opt/sandbox/media-sandbox -exec chmod a-s {} + \
  && [ "$(find / -xdev -perm /6000 -type f | tr '\n' ' ')" = '/opt/sandbox/media-sandbox ' ]
ARG APP_VERSION=dev
ENV NODE_ENV=production \
  APP_VERSION=${APP_VERSION} \
  PORT=8080 \
  DATA_DIR=/data \
  KEYS_DIR=/keys \
  FFMPEG_BIN=/usr/bin/ffmpeg \
  WHISPER_BIN=/opt/whisper/whisper-cli \
  WHISPER_MODEL=/opt/whisper/ggml-small.en.bin \
  MEDIA_SANDBOX=/opt/sandbox/media-sandbox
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
