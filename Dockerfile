FROM node:22-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    ALLOW_NON_LOOPBACK=true \
    PORT=3000 \
    WEALTH_LENS_DB=/data/wealth-lens.db \
    WEALTH_LENS_DATA_DIR=/data

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund

COPY catalog.yaml ./
COPY src ./src
COPY public ./public
COPY data ./data

RUN mkdir -p /data && chown -R node:node /app /data

USER node
EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
