# Build context is the repository root, since the server is an npm workspace and
# needs the root package.json and lockfile to install reproducibly.

# ── Build stage ───────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /repo
COPY package.json package-lock.json .npmrc ./
COPY server/package.json ./server/
RUN npm ci

COPY server/ ./server/
RUN npm --workspace server run build

# ── Production stage ──────────────────────────────────────────────────────────
FROM node:22-alpine AS runner

RUN addgroup -g 1001 -S ptc && adduser -S ptc -u 1001 -G ptc
WORKDIR /repo

COPY package.json package-lock.json .npmrc ./
COPY server/package.json ./server/
RUN npm ci --omit=dev

COPY --from=builder /repo/server/dist ./server/dist
COPY server/drizzle ./server/drizzle

USER ptc

EXPOSE 3002

CMD ["node", "server/dist/main.js"]
