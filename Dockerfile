FROM node:24-slim AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
COPY src ./src
RUN npm ci && npm run build

FROM node:24-slim
ENV NODE_ENV=production DB_PATH=/data/sleeps.db
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
RUN mkdir /data && chown node /data
USER node
CMD ["node", "dist/index.js"]
