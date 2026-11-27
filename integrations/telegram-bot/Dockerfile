# Telegram bot for Marplanner. No dependencies: Node runs the TypeScript sources directly.
FROM node:24.21.0-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6
WORKDIR /app
COPY package.json ./
COPY src ./src
RUN mkdir -p /state && chown node:node /state
ENV NODE_ENV=production STATE_DIR=/state
USER node
CMD ["node", "src/main.ts"]
