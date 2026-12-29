FROM node:22-alpine AS runner

WORKDIR /app

RUN apk add --no-cache chromium nss freetype harfbuzz ca-certificates ttf-freefont fontconfig

ENV PUPPETEER_SKIP_DOWNLOAD=true \
    CRAWLEE_SKIP_BROWSER_INSTALL=1

# Keep one copy of production dependencies on the space-constrained builder.
RUN --mount=type=bind,target=/source \
    apk add --no-cache --virtual .build-deps python3 make g++ \
    && mkdir /tmp/arc-api-build \
    && cp -R /source/. /tmp/arc-api-build/ \
    && cd /tmp/arc-api-build \
    && export npm_config_cache=/tmp/arc-api-build/.npm \
    && npm ci \
    && NODE_OPTIONS=--max-old-space-size=4096 npm run build \
    && npm prune --omit=dev \
    && mv dist node_modules package.json /app/ \
    && cd /app \
    && rm -rf /tmp/arc-api-build \
    && apk del .build-deps

ENV NODE_ENV=production \
    PORT=3000 \
    CHROME_PATH=/usr/bin/chromium-browser \
    ARC_PDF_CONTAINER=1

USER node
RUN node dist/generation/documentation.check.js

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1

CMD ["node", "dist/main.js"]
