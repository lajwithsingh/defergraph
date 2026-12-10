# DeferGraph in one image: dispatch board, MCP endpoint and the Relate live follower.
#
#   docker compose up            (uses this file)
#   docker build -t defergraph . && docker run --rm -p 4173:4173 defergraph
#
# Debian trixie has glibc 2.41. Relate's native library needs 2.39 or newer, so
# the default node:22 images (bookworm, glibc 2.36) cannot load it.
FROM node:22-trixie-slim

# Set by BuildKit: amd64 or arm64. Relate publishes a CLI for both.
ARG TARGETARCH
ARG RELATE_VERSION=v1.4.0

ENV ONNXRUNTIME_NODE_INSTALL=skip \
    DO_NOT_TRACK=1 \
    RELATE_TELEMETRY=0 \
    NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    DEFERGRAPH_TODAY=2026-11-29

# The relate CLI runs the read-only live follower (relate serve --read-only=live).
ADD --chmod=755 https://github.com/relatedb/relate/releases/download/${RELATE_VERSION}/relate-linux-${TARGETARCH} /usr/local/bin/relate

WORKDIR /app

# Dependencies first so code changes do not reinstall them. tsx (a dev
# dependency) runs the TypeScript sources, so dev dependencies stay installed.
COPY package.json package-lock.json .npmrc ./
RUN npm ci --include=dev --no-audit --no-fund && npm cache clean --force

COPY . .

# The MMEL text is not committed (see README, Sources): fetch the two public
# PDFs, check their pinned hashes and extract them, unless a local copy came in
# with the build context. If the download fails the image still builds, on the
# curated layer only.
RUN if [ ! -f sources/extracted/b737ng.json ] || [ ! -f sources/extracted/a320ceo.json ]; then \
      npm run mmel || echo "WARNING: MMEL download failed; building the curated layer only"; \
    fi

# Build the graph store into the image. The embedding cache in build/ means no
# vectors are recomputed; the 23 MB model is copied from build/models when
# present, otherwise downloaded once here. If that fails the store is still
# built and search falls back to keywords.
RUN relate --version && npm run build:graph

EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4173) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "--import", "tsx", "src/app/server.ts"]
