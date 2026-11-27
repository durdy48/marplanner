/** Daily briefings from the chat, on A4 (User Story 5): a menu per day; View sends the A4 sheet
 * as an image, Print sends it straight to the household's network printer over IPP and follows
 * the job, and PDF sends it as a document to print from the phone or keep. The sheet is the one
 * Admin's "Print on A4" lays out, drawn from the stored slip. No language model is involved. */

import { addDays, capitalize, isCalendarDate, type Language, longDate, todayIn } from "./dates.ts";
import { type IppPrinter, IppError, JobState } from "./ipp.ts";
import type { Marplanner, Member } from "./marplanner.ts";
import { escape, texts } from "./messages.ts";
import { pdfFromPages } from "./pdf.ts";
import { decodePng, encodePng } from "./png.ts";
import { pwgDocument } from "./pwg.ts";
import { type A4Sheet, layoutSheet, pageRenderer, renderPage } from "./sheet.ts";
import type { Keyboard, Telegram } from "./telegram.ts";

/** How long a print watcher follows a job before telling the parent it is still waiting. */
export const PRINT_WATCH_MS = 3 * 60_000;
export const PRINT_POLL_MS = 5_000;
/** A freshly generated briefing may still be drawing; the stored image is retried this often. */
export const PREVIEW_TRIES = 6;
export const PREVIEW_RETRY_MS = 2_500;
/** Resolutions: a sharp phone preview, a printable PDF, and the printer's native PWG raster. */
export const PREVIEW_DPI = 150;
export const PDF_DPI = 300;
export const PRINT_DPI = 600;
const A4_POINTS: [number, number] = [595, 842];
const A4_MEDIA = "iso_a4_210x297mm";

export interface BriefingDeps {
  telegram: Telegram;
  api: Marplanner;
  /** The A4 printer; null when none is configured (Print then sends the PDF). */
  printer: IppPrinter | null;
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

// The date is always last, so a member id may itself contain colons (`demo:member:homer`).
// Callback data must fit Telegram's 64 bytes: a member id of up to 48 characters does.
const DATA_RE = /^b([vrpfPRm]):(?:(\S{1,48}):)?(\d{4}-\d{2}-\d{2})$/;

export function briefingData(
  action: "v" | "r" | "p" | "f" | "P" | "R" | "m",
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

type Sheet = { kind: "sheet"; sheet: A4Sheet } | { kind: "missing" | "no-raster" | "rendering" };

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

  /** The stored slip laid out on A4, waiting a little for one still being drawn. */
  async function loadSheet(member: Member, date: string): Promise<Sheet> {
    for (let attempt = 1; ; attempt++) {
      const preview = await deps.api.briefingPreview(member.id, date);
      if (preview.kind === "png") {
        const slip = decodePng(new Uint8Array(await preview.png.arrayBuffer()));
        return { kind: "sheet", sheet: layoutSheet(slip) };
      }
      if (preview.kind !== "rendering" || attempt >= PREVIEW_TRIES) return preview;
      await deps.sleep(PREVIEW_RETRY_MS);
    }
  }

  /** Tells the parent why there is no sheet, with a button to (re)generate it. */
  async function explainMissing(
    chatId: number,
    ctx: Context,
    member: Member,
    date: string,
    kind: "missing" | "no-raster" | "rendering"
  ) {
    const t = texts(ctx.language);
    const name = escape(member.displayName);
    if (kind === "rendering") {
      await deps.telegram.sendMessage(chatId, t.rendering(name));
      return;
    }
    await deps.telegram.sendMessage(
      chatId,
      kind === "missing" ? t.missingBriefing(name) : t.noRaster(name),
      [
        [
          {
            text: kind === "missing" ? t.generate : t.regenerate,
            callback_data: briefingData("r", date, member.id),
          },
        ],
      ]
    );
  }

  function caption(ctx: Context, member: Member, date: string): string {
    return `<b>${escape(member.displayName)}</b> · ${escape(capitalize(longDate(date, ctx.language)))}`;
  }

  async function view(chatId: number, ctx: Context, member: Member, date: string) {
    const loaded = await loadSheet(member, date);
    if (loaded.kind !== "sheet") return explainMissing(chatId, ctx, member, date, loaded.kind);
    const t = texts(ctx.language);
    const keyboard: Keyboard = [
      [
        { text: t.print, callback_data: briefingData("p", date, member.id) },
        { text: t.pdf, callback_data: briefingData("f", date, member.id) },
        { text: t.regenerate, callback_data: briefingData("r", date, member.id) },
      ],
    ];
    const pages = loaded.sheet.layout.pages.length;
    for (let page = 0; page < pages; page += 1) {
      const image = encodePng(renderPage(loaded.sheet, page, PREVIEW_DPI));
      const suffix = pages > 1 ? ` (${page + 1}/${pages})` : "";
      await deps.telegram.sendPhoto(
        chatId,
        new Blob([new Uint8Array(image)], { type: "image/png" }),
        caption(ctx, member, date) + suffix,
        page === pages - 1 ? keyboard : undefined
      );
    }
  }

  async function sendPdf(chatId: number, ctx: Context, member: Member, date: string) {
    deps.telegram.sendTyping(chatId).catch(() => undefined);
    const loaded = await loadSheet(member, date);
    if (loaded.kind !== "sheet") return explainMissing(chatId, ctx, member, date, loaded.kind);
    const pdf = pdfFromPages(
      loaded.sheet.layout.pages.map((_, page) => renderPage(loaded.sheet, page, PDF_DPI))
    );
    await deps.telegram.sendDocument(
      chatId,
      new Blob([new Uint8Array(pdf)], { type: "application/pdf" }),
      `${member.displayName}-${date}.pdf`,
      escape(
        texts(ctx.language).pdfCaption(member.displayName, capitalize(longDate(date, ctx.language)))
      )
    );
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
    printer: IppPrinter,
    userId: number,
    chatId: number,
    language: Language,
    queued: { name: string; jobId: number }[]
  ) {
    const t = texts(language);
    const open = new Map(queued.map((item) => [item.jobId, item.name]));
    const printed: string[] = [];
    let warnedStop = false;
    const deadline = deps.now() + PRINT_WATCH_MS;
    while (open.size && deps.now() < deadline) {
      await deps.sleep(PRINT_POLL_MS);
      for (const [jobId, name] of [...open]) {
        const job = await printer.jobState(jobId);
        if (job.state === JobState.completed) {
          printed.push(name);
          open.delete(jobId);
        } else if (job.state === JobState.canceled || job.state === JobState.aborted) {
          const reason = job.reasons.filter((value) => value !== "none").join(", ");
          await deps.telegram.sendMessage(chatId, t.printFailed(name, escape(reason)));
          open.delete(jobId);
        } else if (job.state === JobState.stopped && !warnedStop) {
          // Paper out or a jam: say so once, and keep following the job.
          warnedStop = true;
          await deps.telegram.sendMessage(chatId, t.printerStopped);
        }
      }
    }
    if (printed.length) {
      let note = "";
      try {
        const status = await printer.printerState();
        if (status.reasons.some((reason) => reason.startsWith("marker-supply-low"))) {
          note = `\n${t.lowInk}`;
        }
      } catch {
        // The ink warning is a courtesy; the print itself is done.
      }
      await deps.telegram.sendMessage(chatId, t.printed(printed.join(", ")) + note);
    }
    if (open.size) {
      await deps.telegram.sendMessage(chatId, t.printWaiting([...open.values()].join(", ")));
    }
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
    const printer = deps.printer;
    if (!printer) {
      await deps.telegram.sendMessage(chatId, t.noPrinter);
      for (const member of members) await sendPdf(chatId, ctx, member, date);
      return;
    }
    deps.telegram.sendTyping(chatId).catch(() => undefined);
    const queued: { name: string; jobId: number }[] = [];
    for (const member of members) {
      const loaded = await loadSheet(member, date);
      if (loaded.kind !== "sheet") {
        await explainMissing(chatId, ctx, member, date, loaded.kind);
        continue;
      }
      const document = pwgDocument(
        loaded.sheet.layout.pages.map((_, page) => pageRenderer(loaded.sheet, page, PRINT_DPI)),
        { dpi: PRINT_DPI, pageSizePt: A4_POINTS, pageSizeName: A4_MEDIA }
      );
      try {
        const jobId = await printer.printJob(document, {
          jobName: `${member.displayName} ${date}`,
          documentFormat: "image/pwg-raster",
          media: A4_MEDIA,
          colorMode: "monochrome",
        });
        queued.push({ name: escape(member.displayName), jobId });
      } catch (error) {
        if (error instanceof IppError && error.status === 0) {
          await deps.telegram.sendMessage(chatId, t.printerUnreachable);
          deps.log({ event: "print", user: userId, outcome: "unreachable" });
          break;
        }
        const reason = error instanceof IppError ? `IPP 0x${error.status.toString(16)}` : "";
        await deps.telegram.sendMessage(chatId, t.printFailed(escape(member.displayName), reason));
      }
    }
    if (!queued.length) return;
    await deps.telegram.sendMessage(chatId, t.queued(queued.map((item) => item.name).join(", ")));
    // The watcher runs beside the update loop, so other messages are not held up for minutes.
    const watcher = watch(printer, userId, chatId, ctx.language, queued)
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
        } else if (action === "f") {
          await sendPdf(chatId, ctx, member, date);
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
