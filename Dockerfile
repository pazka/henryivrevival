# Node application compiled from TypeScript (main.ts -> dist/main.js), served on :3000.
# Build stage: TypeScript 7 (native tsc, ships a static binary per platform, works on alpine/musl).
FROM node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS build
WORKDIR /usr/src/app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json *.ts ./
RUN npm run build

# Runtime: production dependencies only, no compiler; nothing is compiled or cached at start.
FROM node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e
WORKDIR /usr/src/app

# Exact dependency tree from the lockfile, without devDependencies (typescript, @types/*).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

COPY --from=build /usr/src/app/dist ./dist
COPY public ./public
COPY check ./check

# Unprivileged (any uid works: the legacy box runs it as `node`, hosh-deploy as 10001); the only runtime write is the answer mp3 in /tmp, so the rootfs can be read-only.
# The working directory stays /usr/src/app: express.static('public') and dotenv's .env resolve as before.
USER node
# Port from env PORT (default 3000 = the legacy box compose; hosh-deploy's compose sets PORT=8000).
EXPOSE 3000

# GET /healthz on $PORT: key configured, static files present, temp dir writable (never calls OpenAI).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=2s --retries=3 \
  CMD ["node", "/usr/src/app/check/healthcheck.js"]

# Release tag, the `version` of every log line (release.yml passes it; any other build says "dev").
ARG VERSION=dev
ENV APP_VERSION=${VERSION}

# Same as "npm start" (node dist/main.js) without npm at runtime: node is PID 1 and gets docker's SIGTERM itself
# (the shutdown log line), and stdout stays one JSON object per line (no npm banner).
CMD [ "node", "dist/main.js" ]
