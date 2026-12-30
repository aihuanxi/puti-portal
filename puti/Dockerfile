# syntax=docker/dockerfile:1
# Build from the repository root:
#   docker build -f puti/Dockerfile -t puti-portal .
# (docker compose -f puti/docker-compose.yml sets this context for you.)

FROM node:22-alpine AS build
WORKDIR /app/ui
COPY ui/ ./
RUN npm install --legacy-peer-deps && npm run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    KM_PORTAL_HOST=0.0.0.0 \
    KM_PORTAL_PORT=8080 \
    KM_PORTAL_DIST=/app/dist/client \
    KM_GH_ROOT=/data/gh-hook
WORKDIR /app
COPY --from=build /app/ui/dist/client /app/dist/client
COPY puti/server.mjs /app/server.mjs
RUN chmod 0444 /app/server.mjs
# node:22-alpine ships the `node` user as uid/gid 1000, matching host user `mk`,
# so the 0600 files under the read-only /data/gh-hook mount stay readable.
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "/app/server.mjs"]
