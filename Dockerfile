# syntax=docker/dockerfile:1.7
# Preflight Data Studio: web studio + CLI + MCP server in one image.
#   docker build -t preflight-data-studio .
#   docker run --rm -p 4173:4173 preflight-data-studio            # studio on http://localhost:4173
#   docker run --rm -v "$PWD:/work" preflight-data-studio review /work/design.yaml

ARG NODE_IMAGE=node:22-bookworm-slim

# ---------------------------------------------------------------- dependencies (cached until a manifest changes)
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/codegen/package.json packages/codegen/
COPY packages/importers/package.json packages/importers/
COPY packages/agent/package.json packages/agent/
COPY packages/mcp/package.json packages/mcp/
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/
# --legacy-peer-deps: npm's resolver trips on vitest peer sets otherwise.
RUN --mount=type=cache,target=/root/.npm npm ci --legacy-peer-deps --no-audit --no-fund

# ---------------------------------------------------------------- build the web app, then drop dev dependencies
FROM deps AS build
COPY . .
RUN npm run build:web \
 && npm prune --omit=dev --legacy-peer-deps --no-audit --no-fund

# ---------------------------------------------------------------- runtime
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PREFLIGHT_PORT=4173
# The CLI runs TypeScript directly (no Node build step); tsx is the only dev tool kept, pinned to the lockfile version.
RUN --mount=type=cache,target=/root/.npm npm install -g tsx@4.23.15 --no-audit --no-fund
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/apps/cli ./apps/cli
COPY --from=build --chown=node:node /app/apps/web/package.json ./apps/web/package.json
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=build --chown=node:node /app/examples ./examples
USER node
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PREFLIGHT_PORT||4173)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["tsx", "apps/cli/src/main.ts"]
CMD ["serve", "--host", "0.0.0.0", "--port", "4173"]
