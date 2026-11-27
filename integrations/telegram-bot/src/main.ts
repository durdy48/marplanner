/** Entry point: long-poll Telegram and hand each update to the bot, one at a time, so one
 * user's messages are handled in order. The update offset is saved after every update. */

import { createBot } from "./bot.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createIppPrinter } from "./ipp.ts";
import { interpret, transcribe } from "./llm.ts";
import { createMarplanner } from "./marplanner.ts";
import { texts } from "./messages.ts";
import { fileState } from "./state.ts";
import { createTelegram } from "./telegram.ts";

const POLL_SECONDS = 50;
const RETRY_MS = 5_000;

function log(entry: Record<string, unknown>): void {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));
}

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      log({ event: "config-error", message: error.message });
      process.exit(1);
    }
    throw error;
  }

  const state = fileState(config.stateDir);
  const telegram = createTelegram(config.telegramToken);
  const api = createMarplanner({
    baseUrl: config.marplannerUrl,
    bootstrapKey: config.bootstrapKey,
    loadCookie: () => state.get().cookie,
    saveCookie: (cookie) => state.update((data) => void (data.cookie = cookie)),
  });
  const bot = createBot({
    telegram,
    api,
    state,
    allowedUsers: config.allowedUsers,
    interpret: (context, turns) => interpret(config.llm, context, turns),
    transcribe: (audio, language) => transcribe(config.stt, audio, language),
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    morningTime: config.morningTime,
    printer: config.printerUrl ? createIppPrinter(config.printerUrl) : null,
    log,
  });

  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      stopping = true;
      // The state file is written synchronously, so nothing is lost by leaving mid-poll.
      process.exit(0);
    });
  }

  log({
    event: "started",
    users: config.allowedUsers.size,
    llm: config.llm.model,
    morning: config.morningTime,
    printer: config.printerUrl !== null,
  });
  // The menu Telegram shows next to the text box; Spanish, like the household.
  await telegram
    .setCommands([
      { command: "resumenes", description: texts("es").commands.resumenes },
      { command: "hoy", description: texts("es").commands.hoy },
      { command: "start", description: texts("es").commands.start },
    ])
    .catch((error: unknown) => log({ event: "commands-failed", error: (error as Error).message }));
  while (!stopping) {
    await bot.tick();
    let updates;
    try {
      updates = await telegram.getUpdates(state.get().offset, POLL_SECONDS);
    } catch (error) {
      log({ event: "poll-failed", error: (error as Error).message });
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      continue;
    }
    for (const update of updates) {
      try {
        await bot.handle(update);
      } catch (error) {
        log({ event: "update-failed", error: (error as Error).name });
      }
      state.update((data) => void (data.offset = update.update_id + 1));
    }
  }
}

await main();
