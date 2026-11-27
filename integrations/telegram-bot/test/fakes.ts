/** In-memory stand-ins for Marplanner and Telegram, shaped like the real API responses. */

import type {
  DailyMessage,
  EventInput,
  FeedItem,
  Marplanner,
  Member,
  MenuItem,
  Preview,
  Slot,
} from "../src/marplanner.ts";
import { ApiError } from "../src/marplanner.ts";
import { IppError, type IppPrinter, JobState, type PrintOptions } from "../src/ipp.ts";
import { encodePng } from "../src/png.ts";
import type { BotCommand, Keyboard, Telegram, Update } from "../src/telegram.ts";

export const MEMBERS: Member[] = [
  { id: "m-papa", displayName: "Papá", lifecycle: "active" },
  { id: "m-mama", displayName: "Mamá", lifecycle: "active" },
  { id: "m-ana", displayName: "Ana", lifecycle: "active" },
  { id: "m-leo", displayName: "Leo", lifecycle: "active" },
];

export interface PlannedMeal {
  entryId: string;
  slot: Slot;
  label: string;
}

export class FakeApi implements Marplanner {
  timezone = "Europe/Madrid";
  language: "es" | "en" = "es";
  members: Member[] = [...MEMBERS];
  plugins = { "meals-recipes": true, "daily-messages": true };
  planned: PlannedMeal[] = [];
  oneoffs = new Map<string, { date: string; slot: Slot; note: string }>();
  skips = new Set<string>();
  saved = new Map<string, { input: EventInput; memberIds: string[] }>();
  notes = new Map<string, string>();
  calls: string[] = [];
  /** Members with the daily briefing switched on. */
  briefingIds = new Set(["m-ana", "m-leo"]);
  pausedIds = new Set<string>();
  /** Stored briefing images by `memberId@date`; absent means no briefing. */
  previews = new Map<string, Preview>();
  generated: string[] = [];
  /** Name of a method that throws a 500 on its next call. */
  failOn: string | null = null;
  private seq = 0;

  private step(name: string) {
    this.calls.push(name);
    if (this.failOn === name) {
      this.failOn = null;
      throw new ApiError(500, name);
    }
  }

  async household() {
    return { timezone: this.timezone, language: this.language };
  }
  async activeMembers() {
    return this.members;
  }
  async pluginActive(id: "meals-recipes" | "daily-messages") {
    return this.plugins[id];
  }
  async menu(date: string): Promise<MenuItem[]> {
    const planned = this.planned
      .filter((meal) => !this.skips.has(`${meal.entryId}@${date}`))
      .map((meal) => ({ ...meal, source: "recurring" as const }));
    const oneoffs = [...this.oneoffs]
      .filter(([, entry]) => entry.date === date)
      .map(([entryId, entry]) => ({
        entryId,
        slot: entry.slot,
        label: entry.note,
        source: "oneoff" as const,
      }));
    return [...planned, ...oneoffs];
  }
  async skippedMenu(date: string): Promise<MenuItem[]> {
    return this.planned
      .filter((meal) => this.skips.has(`${meal.entryId}@${date}`))
      .map((meal) => ({ ...meal, source: "recurring" as const }));
  }
  async events(): Promise<FeedItem[]> {
    return [...this.saved.entries()].map(([id, event]) => ({
      id,
      title: event.input.title,
      allDay: event.input.allDay,
      occurrenceStart: event.input.allDay ? event.input.startDate : event.input.startUtc,
      assignedTo: event.memberIds,
    }));
  }
  async note(memberId: string, date: string): Promise<DailyMessage | null> {
    const text = this.notes.get(`${memberId}@${date}`);
    return text === undefined ? null : { memberId, date, text };
  }
  async createMeal(input: { date: string; slot: Slot; note: string }) {
    this.step("createMeal");
    const id = `meal-${++this.seq}`;
    this.oneoffs.set(id, input);
    return id;
  }
  async deleteMeal(entryId: string) {
    this.step("deleteMeal");
    return this.oneoffs.delete(entryId);
  }
  async skipPlanned(entryId: string, date: string) {
    this.step("skipPlanned");
    this.skips.add(`${entryId}@${date}`);
  }
  async restorePlanned(entryId: string, date: string) {
    this.step("restorePlanned");
    this.skips.delete(`${entryId}@${date}`);
  }
  async createEvent(input: EventInput) {
    this.step("createEvent");
    const id = `event-${++this.seq}`;
    this.saved.set(id, { input, memberIds: [] });
    return id;
  }
  async assignEvent(eventId: string, memberIds: string[]) {
    this.step("assignEvent");
    const event = this.saved.get(eventId);
    if (!event) throw new ApiError(404, "assignEvent");
    event.memberIds = memberIds;
  }
  async deleteEvent(eventId: string) {
    this.step("deleteEvent");
    return this.saved.delete(eventId);
  }
  async putNote(input: { memberId: string; date: string; text: string }) {
    this.step("putNote");
    this.notes.set(`${input.memberId}@${input.date}`, input.text);
  }
  async deleteNote(memberId: string, date: string) {
    this.step("deleteNote");
    this.notes.delete(`${memberId}@${date}`);
  }
  async briefingMembers() {
    return this.members.filter((member) => this.briefingIds.has(member.id));
  }
  async generateBriefing(memberId: string, date: string) {
    this.step("generateBriefing");
    if (this.pausedIds.has(memberId)) return "paused" as const;
    this.generated.push(`${memberId}@${date}`);
    this.previews.set(`${memberId}@${date}`, slipPreview());
    return "generated" as const;
  }
  async generateAllBriefings(date: string) {
    this.step("generateAllBriefings");
    for (const id of this.briefingIds) await this.generateBriefing(id, date);
    return "generated" as const;
  }
  async briefingPreview(memberId: string, date: string): Promise<Preview> {
    return this.previews.get(`${memberId}@${date}`) ?? { kind: "missing" };
  }
}

export interface Sent {
  chatId: number;
  html: string;
  keyboard?: Keyboard;
  photo?: Blob;
  document?: Blob;
  filename?: string;
}

export class FakeTelegram implements Telegram {
  sent: Sent[] = [];
  answered: string[] = [];
  removed: number[] = [];
  files = new Map<string, Blob>();
  commands: BotCommand[] = [];
  /** Chat ids whose sends fail, like a user who never opened the bot. */
  blocked = new Set<number>();

  async getUpdates(): Promise<Update[]> {
    return [];
  }
  async sendMessage(chatId: number, html: string, keyboard?: Keyboard) {
    if (this.blocked.has(chatId)) throw new Error("Forbidden: bot can't initiate conversation");
    this.sent.push({ chatId, html, ...(keyboard ? { keyboard } : {}) });
  }
  async sendPhoto(chatId: number, photo: Blob, html: string, keyboard?: Keyboard) {
    this.sent.push({ chatId, html, photo, ...(keyboard ? { keyboard } : {}) });
  }
  async sendDocument(chatId: number, document: Blob, filename: string, html: string) {
    this.sent.push({ chatId, html, document, filename });
  }
  async setCommands(commands: readonly BotCommand[]) {
    this.commands = [...commands];
  }
  async sendTyping() {}
  async answerCallback(callbackId: string) {
    this.answered.push(callbackId);
  }
  async removeButtons(_chatId: number, messageId: number) {
    this.removed.push(messageId);
  }
  async downloadFile(fileId: string) {
    const file = this.files.get(fileId);
    if (!file) throw new Error("no such file");
    return file;
  }
  last(): Sent {
    const message = this.sent.at(-1);
    if (!message) throw new Error("nothing sent");
    return message;
  }
}

/** A real slip PNG like Marplanner stores: 576 dots wide, 8-bit grey, blocks that each start
 * with a full-width dark header band after white space, then lines of "text". */
export function slipPng(blocks = 6, blockRows = 300): Buffer {
  const width = 576;
  const height = blocks * blockRows;
  const grey = new Uint8Array(width * height).fill(255);
  for (let block = 0; block < blocks; block += 1) {
    const top = block * blockRows + 20;
    for (let y = top; y < top + 24; y += 1) grey.fill(0, y * width, (y + 1) * width);
    for (let line = 0; line < 8; line += 1) {
      const y0 = top + 40 + line * 28;
      for (let y = y0; y < y0 + 14; y += 1) grey.fill(0, y * width + 30, y * width + 400);
    }
  }
  return encodePng({ width, height, grey });
}

export function slipPreview(): Preview {
  return { kind: "png", png: new Blob([new Uint8Array(slipPng())], { type: "image/png" }) };
}

/** An IPP printer that records documents; each job walks through `states`. */
export class FakePrinter implements IppPrinter {
  jobs: { document: Buffer; options: PrintOptions }[] = [];
  states: number[] = [JobState.processing, JobState.completed];
  reasons: string[] = [];
  printerReasons: string[] = ["none"];
  unreachable = false;
  private polls = new Map<number, number>();

  async printJob(document: Buffer, options: PrintOptions) {
    if (this.unreachable) throw new IppError(0, "printer unreachable: ECONNREFUSED");
    this.jobs.push({ document, options });
    return this.jobs.length;
  }
  async jobState(jobId: number) {
    const poll = this.polls.get(jobId) ?? 0;
    this.polls.set(jobId, poll + 1);
    return { state: this.states[Math.min(poll, this.states.length - 1)], reasons: this.reasons };
  }
  async printerState() {
    return { state: 3, reasons: this.printerReasons };
  }
}
