FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
RUN npm ci --workspace=@profile-bridge/server --include-workspace-root 2>/dev/null || npm install
COPY tsconfig.base.json ./
COPY shared/ ./shared/
COPY server/ ./server/
RUN npm run build -w shared && npm run build -w server

FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY package.json package-lock.json* ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
RUN npm ci --workspace=@profile-bridge/server --include-workspace-root --omit=dev 2>/dev/null || npm install --omit=dev
COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/server/dist ./server/dist
RUN mkdir -p /app/data
ENV PORT=3847
ENV DB_PATH=/app/data/profile-bridge.db
EXPOSE 3847
CMD ["node", "server/dist/index.js"]
