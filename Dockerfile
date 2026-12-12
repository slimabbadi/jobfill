FROM node:26-bookworm-slim AS node-base
WORKDIR /jobfill

FROM node-base AS workspace
RUN npm install --global pnpm@11.11.0 --cache /tmp/npm-cache && rm -rf /tmp/npm-cache
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs ./
COPY web/package.json web/package.json
COPY worker-runtime/package.json worker-runtime/package.json

FROM workspace AS dependencies
RUN pnpm install --frozen-lockfile --ignore-scripts

FROM dependencies AS web-build
COPY src/lib ./src/lib
COPY src/ui ./src/ui
COPY web ./web
ENV NEXT_TELEMETRY_DISABLED=1
RUN mkdir -p web/public && JOBFILL_STANDALONE=1 pnpm --dir web build

FROM node-base AS web
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3400
COPY --from=web-build --chown=node:node /jobfill/web/.next/standalone ./
COPY --from=web-build --chown=node:node /jobfill/web/.next/static ./web/.next/static
COPY --from=web-build --chown=node:node /jobfill/web/public ./web/public
USER node
CMD ["node", "web/server.js"]

# Bundles the worker and the migration script with esbuild. This stage keeps the dev tooling.
FROM dependencies AS worker-build
COPY src/lib ./src/lib
COPY web ./web
RUN pnpm --dir web build:worker

# The one package the bundle loads at runtime, with its production dependencies only.
FROM workspace AS worker-modules
RUN XDG_CACHE_HOME=/tmp/pnpm-cache pnpm --filter jobfill-worker-runtime deploy --legacy --prod --frozen-lockfile --ignore-scripts --store-dir /tmp/pnpm-store /tmp/worker-runtime \
    && rm -rf /tmp/pnpm-cache /tmp/pnpm-store

FROM node-base AS worker
ENV NODE_ENV=production
COPY --from=worker-modules --chown=node:node /tmp/worker-runtime/node_modules ./node_modules
COPY --from=worker-build --chown=node:node /jobfill/web/dist ./web/dist
COPY --chown=node:node web/drizzle ./web/drizzle
WORKDIR /jobfill/web
USER node
CMD ["node", "dist/worker.mjs"]
