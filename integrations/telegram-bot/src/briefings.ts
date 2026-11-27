/** Daily briefings from the chat: a menu per day with View, Regenerate and Print buttons
 * (User Story 5). No language model is involved. Printing goes through Marplanner's queue: the
 * kiosk browser paired with the printer picks the job up, and a watcher reports the outcome. */

import { addDays, capitalize, isCalendarDate, type Language, longDate, todayIn } from "./dates.ts";
import type { Marplanner, Member } from "./marplanner.ts";
import { escape, texts } from "./messages.ts";
import type { Keyboard, Telegram } from "./telegram.ts";

/** How long a print watcher waits for the kiosk to print before telling the parent. */
export const PRINT_WATCH_MS = 3 * 60_000;
export const PRINT_POLL_MS = 5_000;
/** A freshly generated briefing may still be drawing; the preview is retried this often. */
export const PREVIEW_TRIES = 6;
export const PREVIEW_RETRY_MS = 2_500;

export interface BriefingDeps {
  telegram: Telegram;
  api: Marplanner;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(entry: Record<string, unknown>): void;
}

export interface Briefings {
  /** Send the menu for `date` (default: household today). */
  menu(chatId: number, date?: string): Promise<void>;
  /** Handle a `b…` button; false when the data is not a briefing button. */
  handleCallback(userId: number, chatId: number, data: string): Promise<boolean>;
  /** Resolves when every running print watcher has finished (tests and shutdown). */
  idle(): Promise<void>;
}

// Callback data must fit Telegram's 64 bytes: a member id of up to 48 characters does.
// The date is always last, so a member id may itself contain colons (`demo:member:homer`).
const DATA_RE = /^b([vrpPRm]):(?:(\S{1,48}):)?(\d{4}-\d{2}-\d{2})$/;

export function briefingData(
  action: "v" | "r" | "p" | "P" | "R" | "m",
  date: string,
  memberId?: string
): string {
  return memberId ? `b${action}:${memberId}:${date}` : `b${action}:${date}`;
}

interface Context {
  language: Language;
  today: string;
  members: Member[];
}

export function createBriefings(deps: BriefingDeps): Briefings {
  const watchers = new Set<Promise<void>>();

  async function context(): Promise<Context> {
    const [household, members] = await Promise.all([
      deps.api.household(),
      deps.api.briefingMembers(),
    ]);
    return {
      language: household.language,
      today: todayIn(household.timezone, deps.now()),
      members,
    };
  }

  function menuKeyboard(ctx: Context, date: string): Keyboard {
    const t = texts(ctx.language);
    const rows: Keyboard = ctx.members.map((member) => [
      { text: `👁️ ${member.displayName}`, callback_data: briefingData("v", date, member.id) },
      { text: t.regenerate, callback_data: briefingData("r", date, member.id) },
      { text: t.print, callback_data: briefingData("p", date, member.id) },
    ]);
    if (ctx.members.length > 1) {
      rows.push([
        { text: t.printAll, callback_data: briefingData("P", date) },
        { text: t.regenerateAll, callback_data: briefingData("R", date) },
      ]);
    }
    rows.push(
      date === ctx.today
        ? [{ text: t.toTomorrow, callback_data: briefingData("m", addDays(ctx.today, 1)) }]
        : [{ text: t.toToday, callback_data: briefingData("m", ctx.today) }]
    );
    return rows;
  }

  async function sendMenu(chatId: number, ctx: Context, date: string) {
    const t = texts(ctx.language);
    if (!ctx.members.length) {
      await deps.telegram.sendMessage(chatId, t.noBriefingMembers);
      return;
    }
    await deps.telegram.sendMessage(
      chatId,
      `<b>${escape(t.briefingsTitle(longDate(date, ctx.language)))}</b>`,
      menuKeyboard(ctx, date)
    );
  }

  function itemKeyboard(ctx: Context, member: Member, date: string): Keyboard {
    const t = texts(ctx.language);
    return [
      [
        { text: t.print, callback_data: briefingData("p", date, member.id) },
        { text: t.regenerate, callback_data: briefingData("r", date, member.id) },
      ],
    ];
  }

  async function view(chatId: number, ctx: Context, member: Member, date: string) {
    const t = texts(ctx.language);
    const name = escape(member.displayName);
    for (let attempt = 1; ; attempt++) {
      const preview = await deps.api.briefingPreview(member.id, date);
      if (preview.kind === "png") {
        await deps.telegram.sendPhoto(
          chatId,
          preview.png,
          `<b>${name}</b> · ${escape(capitalize(longDate(date, ctx.language)))}`,
          itemKeyboard(ctx, member, date)
        );
        return;
      }
      if (preview.kind === "rendering") {
        if (attempt < PREVIEW_TRIES) {
          await deps.sleep(PREVIEW_RETRY_MS);
          continue;
        }
        await deps.telegram.sendMessage(chatId, t.rendering(name));
        return;
      }
      const regenerate = [
        [
          {
            text: preview.kind === "missing" ? t.generate : t.regenerate,
            callback_data: briefingData("r", date, member.id),
          },
        ],
      ];
      await deps.telegram.sendMessage(
        chatId,
        preview.kind === "missing" ? t.missingBriefing(name) : t.noRaster(name),
        regenerate
      );
      return;
    }
  }

  async function regenerate(chatId: number, ctx: Context, member: Member, date: string) {
    deps.telegram.sendTyping(chatId).catch(() => undefined);
    if ((await deps.api.generateBriefing(member.id, date)) === "paused") {
      await deps.telegram.sendMessage(
        chatId,
        texts(ctx.language).paused(escape(member.displayName))
      );
      return;
    }
    await view(chatId, ctx, member, date);
  }

  async function regenerateAll(chatId: number, ctx: Context, date: string) {
    const t = texts(ctx.language);
    deps.telegram.sendTyping(chatId).catch(() => undefined);
    if ((await deps.api.generateAllBriefings(date)) === "busy") {
      await deps.telegram.sendMessage(chatId, t.busy);
      return;
    }
    await deps.telegram.sendMessage(chatId, t.regeneratedAll);
    await sendMenu(chatId, ctx, date);
  }

  async function watch(
    userId: number,
    chatId: number,
    language: Language,
    queued: { name: string; jobId: string }[]
  ) {
    const t = texts(language);
    const open = new Map(queued.map((item) => [item.jobId, item.name]));
    const printed: string[] = [];
    const deadline = deps.now() + PRINT_WATCH_MS;
    while (open.size && deps.now() < deadline) {
      await deps.sleep(PRINT_POLL_MS);
      for (const [jobId, name] of [...open]) {
        const job = await deps.api.printJob(jobId);
        const state = job?.derivedState ?? "cancelled";
        if (state === "printed") {
          printed.push(name);
        } else if (state === "failed" || state === "dead-letter") {
          await deps.telegram.sendMessage(
            chatId,
            t.printFailed(name, escape(job?.failureReason ?? ""))
          );
        } else if (state === "cancelled") {
          await deps.telegram.sendMessage(chatId, t.printCancelled(name));
        } else {
          continue;
        }
        open.delete(jobId);
      }
    }
    if (printed.length) await deps.telegram.sendMessage(chatId, t.printed(printed.join(", ")));
    if (open.size)
      await deps.telegram.sendMessage(chatId, t.printWaiting([...open.values()].join(", ")));
    deps.log({
      event: "print",
      user: userId,
      printed: printed.length,
      waiting: open.size,
      jobs: queued.length,
    });
  }

  async function print(
    userId: number,
    chatId: number,
    ctx: Context,
    members: Member[],
    date: string
  ) {
    const t = texts(ctx.language);
    const queued: { name: string; jobId: string }[] = [];
    for (const member of members) {
      const name = escape(member.displayName);
      const result = await deps.api.printBriefing(member.id, date);
      if (result.kind === "queued") queued.push({ name, jobId: result.jobId });
      else if (result.kind === "inactive") {
        await deps.telegram.sendMessage(chatId, t.printInactive);
        return;
      } else {
        await deps.telegram.sendMessage(
          chatId,
          result.kind === "missing" ? t.missingBriefing(name) : t.noRaster(name),
          [[{ text: t.regenerate, callback_data: briefingData("r", date, member.id) }]]
        );
      }
    }
    if (!queued.length) return;
    await deps.telegram.sendMessage(chatId, t.queued(queued.map((item) => item.name).join(", ")));
    // The watcher runs beside the update loop, so other messages are not held up for minutes.
    const watcher = watch(userId, chatId, ctx.language, queued)
      .catch((error: unknown) => {
        deps.log({
          event: "print",
          user: userId,
          outcome: "watch-failed",
          error: (error as Error).name,
        });
      })
      .finally(() => watchers.delete(watcher));
    watchers.add(watcher);
  }

  return {
    async menu(chatId, date) {
      const ctx = await context();
      await sendMenu(chatId, ctx, date ?? ctx.today);
    },
    async handleCallback(userId, chatId, data) {
      const match = DATA_RE.exec(data);
      if (!match || !isCalendarDate(match[3])) return false;
      const [, action, memberId, date] = match;
      const ctx = await context();
      if (action === "m") {
        await sendMenu(chatId, ctx, date);
      } else if (action === "R") {
        await regenerateAll(chatId, ctx, date);
      } else if (action === "P") {
        await print(userId, chatId, ctx, ctx.members, date);
      } else {
        const member = ctx.members.find((candidate) => candidate.id === memberId);
        if (!member) {
          // The member left the briefing since the menu was sent: show the current list.
          await sendMenu(chatId, ctx, date);
        } else if (action === "v") {
          await view(chatId, ctx, member, date);
        } else if (action === "r") {
          await regenerate(chatId, ctx, member, date);
        } else {
          await print(userId, chatId, ctx, [member], date);
        }
      }
      deps.log({ event: "briefing", user: userId, action });
      return true;
    },
    async idle() {
      while (watchers.size) await Promise.all([...watchers]);
    },
  };
}
