# Telegram bot for Marplanner. No dependencies: Node runs the TypeScript sources directly.
# Built from the repository root: the bot imports Admin's A4 layout (a4Layout.ts) so the sheet
# it prints is laid out exactly like "Print on A4" in the browser.
FROM node:24.21.0-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6
WORKDIR /app
RUN echo '{"type":"module"}' > package.json
COPY src/client/daily-briefing/admin/a4Layout.ts src/client/daily-briefing/admin/a4Layout.ts
COPY integrations/telegram-bot/package.json integrations/telegram-bot/package.json
COPY integrations/telegram-bot/src integrations/telegram-bot/src
RUN mkdir -p /state && chown node:node /state
WORKDIR /app/integrations/telegram-bot
ENV NODE_ENV=production STATE_DIR=/state
USER node
CMD ["node", "src/main.ts"]
