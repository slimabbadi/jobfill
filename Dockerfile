FROM node:26-bookworm-slim AS node-base
WORKDIR /jobfill

FROM node-base AS dependencies
RUN npm install --global pnpm@11.11.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json web/package.json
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

FROM dependencies AS worker
ENV NODE_ENV=production
COPY src/lib ./src/lib
COPY web/tsconfig.json web/drizzle.config.ts ./web/
COPY web/drizzle ./web/drizzle
COPY web/lib ./web/lib
COPY web/worker ./web/worker
WORKDIR /jobfill/web
USER node
CMD ["node", "--import", "tsx", "worker/index.ts"]
