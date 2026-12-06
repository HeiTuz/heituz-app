# HeiTuz 베타 cloud 서버. 호스트와 무관한 이미지다. 비밀값은 실행 환경에서 넣는다.
FROM node:24.17.0-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=optional && npm rebuild better-sqlite3
COPY . .
RUN npm run build:cloud && npm prune --omit=dev --ignore-scripts

FROM node:24.17.0-slim
WORKDIR /app
ENV NODE_ENV=production \
    IMGGEN2_CLOUD_HOST=0.0.0.0 \
    IMGGEN2_CLOUD_PORT=8080 \
    IMGGEN2_CLOUD_DB_PATH=/data/cloud.sqlite \
    IMGGEN2_CLOUD_REQUIRE_CONSENT=1 \
    IMGGEN2_CLOUD_FIRST_GRANT_CREDITS=100 \
    IMGGEN2_CLOUD_PRICING_POLICY_PATH=/app/cloud/config/beta-pricing.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist/cloud ./dist/cloud
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/cloud/config ./cloud/config
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
CMD ["node", "dist/cloud/cloud/main.js"]
