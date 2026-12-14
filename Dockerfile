# --- Stage 1: Build ---
FROM node:26-alpine3.23 AS builder

WORKDIR /usr/src/app

# Install dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
    && pnpm install --frozen-lockfile

# Copy source and build
COPY . .
RUN pnpm run bundle

# --- Stage 2: Runtime ---
# Stage 2: Build a minimal distroless image
FROM alpine:3.25
# Set environment variables
ENV NODE_ENV=production
ENV DATA_PATH=/data
ENV SESSION_FILE=/data/session.json

RUN apk add --no-cache \
    nodejs \
    ca-certificates \
    && rm -rf /var/cache/apk/* \
    && rm -rf /tmp/*

WORKDIR /usr/src/app
RUN mkdir /data
COPY --from=builder /usr/src/app/dist/index.cjs ./index.cjs

CMD ["node", "index.cjs"]