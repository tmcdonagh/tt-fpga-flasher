# Slow, but only repeated when the tools themselves change.
FROM node:22-slim AS toolchain
WORKDIR /app
COPY web/toolchain web/toolchain
RUN node web/toolchain/build.mjs

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/server/examples.json server/examples.json
COPY --from=build /app/web/dist web/dist
COPY --from=toolchain /app/web/toolchain/dist web/toolchain/dist
COPY LICENSE .
RUN mkdir /data /box && chown node:node /data /box
USER node
ENV NODE_ENV=production CACHE_DIR=/data BOX_DATA_DIR=/box
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server/dist/main.js"]
