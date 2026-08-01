# Build context is the repository root, since the server is an npm workspace and
# needs the root package.json and lockfile to install reproducibly.
#
# Debian rather than Alpine: the providers read airline sites through Chromium,
# and Playwright ships no musl builds.

# ── Build stage ───────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS builder

WORKDIR /repo
COPY package.json package-lock.json .npmrc ./
COPY server/package.json ./server/
# The browser is pulled in the runtime stage instead, where it is actually used.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm ci

COPY server/ ./server/
RUN npm --workspace server run build

# ── Production stage ──────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS runner

# Outside any home directory, so the browser is readable by the unprivileged
# user that runs the server rather than only by the root account that fetched it.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

RUN groupadd -g 1001 ptc && useradd -u 1001 -g ptc -m ptc
WORKDIR /repo

COPY package.json package-lock.json .npmrc ./
COPY server/package.json ./server/
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm ci --omit=dev

# Installed through the Playwright that npm just resolved, so the browser and
# the driver can never disagree about their version.
#
# Xvfb is a virtual display, and it is not optional. United's edge rejects
# headless Chromium outright — the connection is reset with an HTTP/2 protocol
# error before any page loads, while the same request from a headed browser
# succeeds. So the container runs a real headed browser and gives it a display
# that does not exist.
RUN npx playwright install --with-deps chromium \
    && apt-get update \
    && apt-get install -y --no-install-recommends xvfb xauth \
    && chmod -R a+rX /ms-playwright \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /repo/server/dist ./server/dist
COPY server/drizzle ./server/drizzle
COPY --chmod=755 server/docker-entrypoint.sh /usr/local/bin/ptc-entrypoint

USER ptc

EXPOSE 3002

ENTRYPOINT ["ptc-entrypoint"]
CMD ["node", "server/dist/main.js"]
