/** "What's on a day": read from the API and written out by the bot itself. The day's contents
 * never go to the language model (User Story 2). */

import { addDays, capitalize, type Language, localTime, localToUtc, longDate } from "./dates.ts";
import type { DailyMessage, FeedItem, Marplanner, Member, MenuItem } from "./marplanner.ts";
import { SLOTS } from "./marplanner.ts";
import { escape, slotName, texts } from "./messages.ts";

export interface DayData {
  events: FeedItem[];
  menu: MenuItem[];
  skipped: MenuItem[];
  notes: DailyMessage[];
}

export async function readDay(
  api: Marplanner,
  date: string,
  timezone: string,
  members: readonly Member[],
  plugins: { meals: boolean; notes: boolean }
): Promise<DayData> {
  const [events, menu, skipped, notes] = await Promise.all([
    api.events(
      localToUtc(date, "00:00", timezone),
      localToUtc(addDays(date, 1), "00:00", timezone)
    ),
    plugins.meals ? api.menu(date) : [],
    plugins.meals ? api.skippedMenu(date) : [],
    plugins.notes
      ? Promise.all(members.map((member) => api.note(member.id, date))).then((found) =>
          found.filter((note): note is DailyMessage => note !== null)
        )
      : [],
  ]);
  return { events, menu, skipped, notes };
}

export function dayText(
  date: string,
  day: DayData,
  language: Language,
  timezone: string,
  members: readonly Member[]
): string {
  const t = texts(language);
  const name = (id: string) => members.find((member) => member.id === id)?.displayName ?? id;
  const lines = [`<b>${escape(capitalize(longDate(date, language)))}</b>`];

  // All-day first, then by start, as the quick-changes page lists them.
  const events = [...day.events].sort(
    (a, b) =>
      Number(b.allDay) - Number(a.allDay) ||
      Date.parse(a.occurrenceStart) - Date.parse(b.occurrenceStart)
  );
  if (events.length) {
    lines.push("", `<b>${t.events}</b>`);
    for (const event of events) {
      const when = event.allDay ? t.allDay : localTime(event.occurrenceStart, timezone);
      const who = event.assignedTo.length ? ` · ${event.assignedTo.map(name).join(", ")}` : "";
      lines.push(`• ${when}: ${escape((event.decoratedTitle ?? event.title) + who)}`);
    }
  }

  const meals = [
    ...day.menu.map((item) => ({ item, skipped: false })),
    ...day.skipped.map((item) => ({ item, skipped: true })),
  ].sort((a, b) => SLOTS.indexOf(a.item.slot) - SLOTS.indexOf(b.item.slot));
  if (meals.length) {
    lines.push("", `<b>${t.menu}</b>`);
    for (const { item, skipped } of meals) {
      const label = `${slotName(item.slot, language)}: ${escape(item.label)}`;
      lines.push(skipped ? `• <s>${label}</s> <i>(${t.skipped})</i>` : `• ${label}`);
    }
  }

  if (day.notes.length) {
    lines.push("", `<b>${t.notes}</b>`);
    for (const note of day.notes)
      lines.push(`• ${escape(name(note.memberId))}: ${escape(note.text)}`);
  }

  if (lines.length === 1) lines.push(t.dayEmpty);
  return lines.join("\n");
}
