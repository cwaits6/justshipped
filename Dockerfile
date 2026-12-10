# SPDX-License-Identifier: Apache-2.0

# Builds the Linux executable from source, so the image never depends on a published release.
# The stage runs on the build machine and cross-compiles for the target, so no emulation is needed.
FROM --platform=$BUILDPLATFORM docker.io/oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS build
ARG TARGETARCH
WORKDIR /src
COPY . .
RUN bun install --frozen-lockfile
RUN case "$TARGETARCH" in \
      amd64) arch=x64 ;; \
      arm64) arch=arm64 ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && bun scripts/build.ts --compile "bun-linux-$arch" \
    && mkdir /out \
    && mv "dist/justshipped-linux-$arch" /out/justshipped
# The repository mounted at /work belongs to the host's user, not the image's, and git
# refuses to read a repository owned by someone else unless it is marked safe.
RUN printf '[safe]\n\tdirectory = *\n' > /out/gitconfig

# Playwright's image carries Chromium and its system libraries, for screenshots.
FROM mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5
COPY --from=build /out/justshipped /usr/local/bin/justshipped
COPY --from=build /out/gitconfig /etc/gitconfig
WORKDIR /work
USER pwuser
ENTRYPOINT ["justshipped"]
