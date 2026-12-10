# syntax=docker/dockerfile:1
# The perch daemon in a container: docker build -t perch .
# Base images are pinned by digest; the tag in the comment says what it is.

# The web client, embedded into the binary at build time.
# node:22-bookworm-slim
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
# No install scripts: dependencies only run inside the build itself.
RUN npm ci --ignore-scripts
COPY web/ ./
RUN npm run build

# rust:1.100-slim-bookworm
FROM rust:1.100-slim-bookworm@sha256:e7e97f5b70b6b2ddad4aa07a235d2cf56863618ea254483aebf9e93fbac6f3bc AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock build.rs ./
COPY src ./src
COPY web/placeholder ./web/placeholder
COPY --from=web /src/web/dist ./web/dist
# On a small machine cap the parallel rustc jobs: --build-arg CARGO_BUILD_JOBS=2
ARG CARGO_BUILD_JOBS
RUN cargo build --locked --release --bin perch ${CARGO_BUILD_JOBS:+--jobs "$CARGO_BUILD_JOBS"}

# debian:bookworm-slim
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
# A shell and a pty for terminal panes, git for worktrees, tini to reap the
# processes panes leave behind.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid 1000 perch \
 && useradd --uid 1000 --gid perch --create-home --shell /bin/bash perch \
 && mkdir /config /state /workspace \
 && chown perch:perch /config /state /workspace
COPY --from=build /src/target/release/perch /usr/local/bin/perch
COPY contrib/docker/entrypoint.sh /usr/local/bin/perch-entrypoint
ENV PERCH_CONFIG_DIR=/config \
    XDG_STATE_HOME=/state \
    XDG_RUNTIME_DIR=/tmp/perch-run \
    SHELL=/bin/bash
# The opt-in for a non-loopback listen is not an ENV here: the entrypoint sets it
# on the daemon it starts, so panes and derived images do not inherit it.
LABEL org.opencontainers.image.title="perch" \
      org.opencontainers.image.description="Run coding agents on your own server" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/elyesghazel/perch" \
      org.opencontainers.image.url="https://github.com/elyesghazel/perch"
USER perch
WORKDIR /workspace
# Config (config.toml), state (paired devices, agent history, trusted folders)
# and the folders agents work in.
VOLUME ["/config", "/state", "/workspace"]
EXPOSE 7878
# Is the daemon accepting connections? A bare TCP connect: no request, no
# state, nothing about the daemon is read.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/7878"]
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/perch-entrypoint"]
