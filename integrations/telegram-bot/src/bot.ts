/** One Telegram update in, at most one reply out. Only listed users in private chats get past
 * the first check (FR-001); everyone else causes no API call, no model call and no reply. */

import { checkCalls, type Change } from "./actions.ts";
import { briefingData, createBriefings } from "./briefings.ts";
import { type Language, todayIn } from "./dates.ts";
import { dayText, readDay } from "./day.ts";
import type { IppPrinter } from "./ipp.ts";
import { morningDue } from "./morning.ts";
import { applyBatch, BatchError, undoBatch } from "./executor.ts";
import type { ChatTurn, InterpretContext, Interpretation } from "./llm.ts";
import { ModelError } from "./llm.ts";
import { ApiError, type Marplanner, type Member } from "./marplanner.ts";
import { escape, problemText, savedText, texts, undoText } from "./messages.ts";
import type { StateStore } from "./state.ts";
import { type Telegram, TelegramError, type TelegramMessage, type Update } from "./telegram.ts";

export const MAX_VOICE_SECONDS = 120;
/** A clarifying question waits this long for its answer before the next message starts afresh. */
export const PENDING_MS = 10 * 60_000;
const MAX_PENDING_TURNS = 6;

export interface BotDeps {
  telegram: Telegram;
  api: Marplanner;
  state: StateStore;
  allowedUsers: ReadonlySet<number>;
  interpret(context: InterpretContext, turns: readonly ChatTurn[]): Promise<Interpretation>;
  transcribe(audio: Blob, language: Language): Promise<string>;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** The A4 network printer; null when none is configured. */
  printer: IppPrinter | null;
  /** Household time (HH:MM) of the morning summary; null when it is off. */
  morningTime: string | null;
  /** Structured log line; callers pass ids and outcomes only, never message text (FR-012). */
  log(entry: Record<string, unknown>): void;
}

export interface Bot {
  handle(update: Update): Promise<void>;
  /** Called between polls: sends the morning summary when it is due. */
  tick(): Promise<void>;
  /** Resolves when background work (print watchers) has finished. */
  idle(): Promise<void>;
}

class VoiceError extends Error {
  readonly reason: "download" | "transcribe";
  readonly cause: unknown;
  constructor(reason: "download" | "transcribe", cause: unknown) {
    super(reason);
    this.reason = reason;
    this.cause = cause;
  }
}

interface Household {
  timezone: string;
  language: Language;
  members: Member[];
  meals: boolean;
  notes: boolean;
}

export function createBot(deps: BotDeps): Bot {
  const pending = new Map<number, { turns: ChatTurn[]; at: number }>();
  // Errors are worded in the last language Marplanner reported; Spanish until it answers once.
  let language: Language = "es";
  const briefings = createBriefings(deps);

  const allowed = (userId: number | undefined, chatType: string | undefined) =>
    userId !== undefined && chatType === "private" && deps.allowedUsers.has(userId);

  async function household(): Promise<Household> {
    const [settings, members, meals, notes] = await Promise.all([
      deps.api.household(),
      deps.api.activeMembers(),
      deps.api.pluginActive("meals-recipes"),
      deps.api.pluginActive("daily-messages"),
    ]);
    language = settings.language;
    return { ...settings, members, meals, notes };
  }

  function failureText(error: unknown): string {
    const t = texts(language);
    if (error instanceof VoiceError) {
      if (error.reason === "download") return t.failedTelegram;
      return error.cause instanceof ModelError && error.cause.status === 429
        ? t.rateLimited
        : t.failedVoice;
    }
    if (error instanceof ModelError) return error.status === 429 ? t.rateLimited : t.failedModel;
    return t.failedMarplanner;
  }

  function errorKind(error: unknown): string {
    if (error instanceof VoiceError) return `voice-${error.reason}`;
    if (error instanceof ModelError) return `model-${error.status}`;
    if (error instanceof BatchError) {
      return error.cause instanceof ApiError ? `batch-api-${error.cause.status}` : "batch";
    }
    if (error instanceof ApiError) return `api-${error.status}`;
    if (error instanceof TelegramError) return "telegram";
    return "unexpected";
  }

  async function undoLatest(userId: number, chatId: number, batchId?: string): Promise<string> {
    const t = texts(language);
    const batch = deps.state.get().batches[String(userId)];
    let outcome = "undone";
    let reply: string;
    if (!batch) {
      outcome = "nothing";
      reply = t.nothingToUndo;
    } else if (batchId !== undefined && batch.id !== batchId) {
      outcome = "not-latest";
      reply = t.notLatest;
    } else if (batch.undone) {
      outcome = "already";
      reply = t.alreadyUndone;
    } else {
      const { members } = await household();
      const results = await undoBatch(deps.api, batch);
      deps.state.update((data) => {
        const stored = data.batches[String(userId)];
        if (stored?.id === batch.id) stored.undone = true;
      });
      reply = undoText(results, language, members);
    }
    await deps.telegram.sendMessage(chatId, reply);
    deps.log({ event: "undo", user: userId, outcome });
    return outcome;
  }

  async function save(
    userId: number,
    chatId: number,
    changes: Change[],
    home: Household,
    prefix: string
  ) {
    const { batch, saved } = await applyBatch(deps.api, changes, home.timezone, deps.now());
    deps.state.update((data) => {
      data.batches[String(userId)] = batch;
    });
    await deps.telegram.sendMessage(
      chatId,
      prefix + savedText(saved, home.language, home.members),
      [[{ text: texts(home.language).undo, callback_data: `undo:${batch.id}` }]]
    );
    deps.log({
      event: "message",
      user: userId,
      outcome: "saved",
      changes: changes.map((change) => change.type),
    });
  }

  async function understand(userId: number, chatId: number, text: string, transcript: boolean) {
    const home = await household();
    const prefix = transcript ? `<i>«${escape(text)}»</i>\n\n` : "";
    const now = deps.now();
    const earlier = pending.get(userId);
    const turns: ChatTurn[] = [
      ...(earlier && now - earlier.at < PENDING_MS ? earlier.turns : []),
      { role: "user" as const, content: text },
    ].slice(-MAX_PENDING_TURNS);
    pending.delete(userId);

    const today = todayIn(home.timezone, now);
    const result = await deps.interpret(
      { today, language: home.language, members: home.members.map((member) => member.displayName) },
      turns
    );

    const ask = async (question: string, outcome: string) => {
      pending.set(userId, { turns: [...turns, { role: "assistant", content: question }], at: now });
      await deps.telegram.sendMessage(chatId, prefix + escape(question));
      deps.log({ event: "message", user: userId, outcome });
    };

    if (result.kind === "reply") return ask(result.text, "question");
    const checked = checkCalls(result.calls, {
      today,
      members: home.members,
      mealsActive: home.meals,
      notesActive: home.notes,
    });
    if (!checked.ok) return ask(problemText(checked.problem, home.language), checked.problem.code);

    const { plan } = checked;
    if (plan.kind === "undo") {
      if (prefix) await deps.telegram.sendMessage(chatId, prefix.trim());
      await undoLatest(userId, chatId);
      return;
    }
    if (plan.kind === "briefings") {
      if (prefix) await deps.telegram.sendMessage(chatId, prefix.trim());
      await briefings.menu(chatId, plan.date);
      deps.log({ event: "message", user: userId, outcome: "briefings" });
      return;
    }
    if (plan.kind === "show") {
      const day = await readDay(deps.api, plan.date, home.timezone, home.members, home);
      await deps.telegram.sendMessage(
        chatId,
        prefix + dayText(plan.date, day, home.language, home.timezone, home.members)
      );
      deps.log({ event: "message", user: userId, outcome: "show" });
      return;
    }
    await save(userId, chatId, plan.changes, home, prefix);
  }

  /** Today's agenda, menu and notes, with a button to the briefings. */
  async function todayMessage(): Promise<{ html: string; date: string }> {
    const home = await household();
    const date = todayIn(home.timezone, deps.now());
    const day = await readDay(deps.api, date, home.timezone, home.members, home);
    return { html: dayText(date, day, home.language, home.timezone, home.members), date };
  }

  function briefingsButton(date: string) {
    return [[{ text: texts(language).briefingsButton, callback_data: briefingData("m", date) }]];
  }

  async function showToday(chatId: number) {
    const { html, date } = await todayMessage();
    await deps.telegram.sendMessage(chatId, html, briefingsButton(date));
  }

  // The household timezone, refreshed hourly, so idle ticks do not call Marplanner.
  let zone: { timezone: string; at: number } | null = null;

  async function sendMorning() {
    if (!deps.morningTime) return;
    const now = deps.now();
    if (!zone || now - zone.at > 3_600_000) {
      zone = { timezone: (await deps.api.household()).timezone, at: now };
    }
    const due = morningDue(now, zone.timezone, deps.morningTime, deps.state.get().morningSent);
    if (!due) return;
    const { html, date } = await todayMessage();
    // Marked first: a crash halfway must not send the summary twice.
    deps.state.update((data) => {
      data.morningSent = due;
    });
    for (const userId of deps.allowedUsers) {
      try {
        await deps.telegram.sendMessage(
          userId,
          `${escape(texts(language).goodMorning)}\n\n${html}`,
          briefingsButton(date)
        );
        deps.log({ event: "morning", user: userId, outcome: "sent" });
      } catch (error) {
        // A parent who never opened the bot cannot be messaged first (Telegram 403).
        deps.log({ event: "morning", user: userId, outcome: "failed", error: errorKind(error) });
      }
    }
  }

  async function onMessage(message: TelegramMessage, userId: number) {
    const chatId = message.chat.id;
    const text = message.text?.trim();
    if (text === "/start" || text === "/help" || text?.startsWith("/start ")) {
      try {
        await household();
      } catch {
        // The help text is still useful in the default language.
      }
      await deps.telegram.sendMessage(chatId, escape(texts(language).help));
      return;
    }
    if (text === "/resumenes" || text === "/hoy") {
      try {
        if (text === "/resumenes") await briefings.menu(chatId);
        else await showToday(chatId);
      } catch (error) {
        deps.log({ event: "command", user: userId, outcome: "failed", error: errorKind(error) });
        await deps.telegram.sendMessage(chatId, failureText(error));
      }
      return;
    }
    if (!text && !message.voice) {
      await deps.telegram.sendMessage(chatId, texts(language).unsupported);
      return;
    }
    if (message.voice && message.voice.duration > MAX_VOICE_SECONDS) {
      await deps.telegram.sendMessage(chatId, texts(language).voiceTooLong);
      return;
    }
    deps.telegram.sendTyping(chatId).catch(() => undefined);
    try {
      if (message.voice) {
        let audio: Blob;
        try {
          audio = await deps.telegram.downloadFile(message.voice.file_id);
        } catch (error) {
          throw new VoiceError("download", error);
        }
        let heard: string;
        try {
          heard = await deps.transcribe(audio, language);
        } catch (error) {
          throw new VoiceError("transcribe", error);
        }
        await understand(userId, chatId, heard, true);
      } else if (text) {
        await understand(userId, chatId, text, false);
      }
    } catch (error) {
      deps.log({ event: "message", user: userId, outcome: "failed", error: errorKind(error) });
      await deps.telegram.sendMessage(chatId, failureText(error));
    }
  }

  return {
    async handle(update) {
      const callback = update.callback_query;
      if (callback) {
        const chat = callback.message?.chat;
        if (!allowed(callback.from.id, chat?.type) || !chat || !callback.message) return;
        await deps.telegram.answerCallback(callback.id);
        if (callback.data?.startsWith("b")) {
          try {
            await briefings.handleCallback(callback.from.id, chat.id, callback.data);
          } catch (error) {
            deps.log({
              event: "briefing",
              user: callback.from.id,
              outcome: "failed",
              error: errorKind(error),
            });
            await deps.telegram.sendMessage(chat.id, failureText(error));
          }
          return;
        }
        const batchId = callback.data?.startsWith("undo:") ? callback.data.slice(5) : null;
        if (batchId === null) return;
        try {
          await undoLatest(callback.from.id, chat.id, batchId);
        } catch (error) {
          deps.log({
            event: "undo",
            user: callback.from.id,
            outcome: "failed",
            error: errorKind(error),
          });
          await deps.telegram.sendMessage(chat.id, failureText(error));
          return;
        }
        await deps.telegram
          .removeButtons(chat.id, callback.message.message_id)
          .catch(() => undefined);
        return;
      }
      const message = update.message;
      if (!message || !allowed(message.from?.id, message.chat.type)) return;
      await onMessage(message, message.from!.id);
    },
    async tick() {
      try {
        await sendMorning();
      } catch (error) {
        deps.log({ event: "morning", outcome: "failed", error: errorKind(error) });
      }
    },
    idle: () => briefings.idle(),
  };
}
