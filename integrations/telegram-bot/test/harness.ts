/** Shared set-up for the bot tests: a bot wired to fakes, a fake clock and update builders. */

import { type BotDeps, createBot } from "../src/bot.ts";
import type { ChatTurn, InterpretContext, Interpretation } from "../src/llm.ts";
import { memoryState } from "../src/state.ts";
import type { Update } from "../src/telegram.ts";
import { FakeApi, FakePrinter, FakeTelegram } from "./fakes.ts";

export const PAPA = 111;
export const STRANGER = 999;
// Friday 27 November 2026, 10:00 in Madrid.
export const NOW = Date.parse("2026-11-27T09:00:00Z");

export function setup(
  answers: Interpretation[] = [],
  morningTime: string | null = null,
  users: number[] = [PAPA],
  printer: FakePrinter | null = new FakePrinter()
) {
  let clock = NOW;
  const api = new FakeApi();
  const telegram = new FakeTelegram();
  const state = memoryState();
  const logs: Record<string, unknown>[] = [];
  const seen: { context: InterpretContext; turns: ChatTurn[] }[] = [];
  const transcribed: string[] = [];
  const deps: BotDeps = {
    telegram,
    api,
    state,
    allowedUsers: new Set(users),
    async interpret(context, turns) {
      seen.push({ context, turns: [...turns] });
      const next = answers.shift();
      if (!next) throw new Error("unexpected model call");
      return next;
    },
    async transcribe(audio) {
      const text = await audio.text();
      transcribed.push(text);
      return text;
    },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    morningTime,
    printer,
    log: (entry) => logs.push(entry),
  };
  const setClock = (ms: number) => {
    clock = ms;
  };
  return { bot: createBot(deps), api, telegram, state, logs, seen, transcribed, setClock, printer };
}

let updateId = 0;
export const nextUpdateId = (): number => ++updateId;
export function text(from: number, value: string, chatType = "private"): Update {
  return {
    update_id: ++updateId,
    message: {
      message_id: updateId,
      from: { id: from },
      chat: { id: from, type: chatType },
      text: value,
    },
  };
}
export function press(from: number, data: string, messageId = 1): Update {
  return {
    update_id: ++updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: from },
      data,
      message: { message_id: messageId, chat: { id: from, type: "private" } },
    },
  };
}
export const calls = (
  ...list: { name: string; args: Record<string, unknown> }[]
): Interpretation => ({
  kind: "actions",
  calls: list,
});
