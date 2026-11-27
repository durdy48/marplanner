/** Saves one message's changes as a batch (FR-007) and reverts a batch on Undo (FR-009). The
 * calls mirror the quick-changes page; the undo record keeps just enough to put things back. */

import type { Change } from "./actions.ts";
import { addDays, localToUtc } from "./dates.ts";
import type { Marplanner, MenuItem } from "./marplanner.ts";

export const EVENT_MINUTES = 60;

export type UndoItem =
  | { type: "meal"; entryId: string; date: string; skipped: string[] }
  | { type: "event"; eventId: string }
  | { type: "note"; memberId: string; date: string; written: string; previous: string | null };

export interface Batch {
  id: string;
  createdAt: number;
  items: UndoItem[];
  undone: boolean;
}

/** What a saved change did, for the reply. */
export interface Saved {
  change: Change;
  /** Planned meals the new meal stands in for (labels). */
  replaced: string[];
  /** The note text it overwrote, if any. */
  overwrote: string | null;
}

export class BatchError extends Error {
  readonly cause: unknown;
  constructor(cause: unknown) {
    super("batch failed and was rolled back");
    this.cause = cause;
  }
}

async function apply(
  api: Marplanner,
  change: Change,
  timezone: string,
  record: (item: UndoItem) => void
): Promise<Saved> {
  switch (change.type) {
    case "meal": {
      const planned: MenuItem[] =
        change.mode === "instead"
          ? (await api.menu(change.date)).filter(
              (item) => item.slot === change.slot && item.source === "recurring"
            )
          : [];
      const entryId = await api.createMeal({
        date: change.date,
        slot: change.slot,
        note: change.text,
      });
      const item: UndoItem = { type: "meal", entryId, date: change.date, skipped: [] };
      record(item);
      for (const meal of planned) {
        await api.skipPlanned(meal.entryId, change.date);
        item.skipped.push(meal.entryId);
      }
      return { change, replaced: planned.map((meal) => meal.label), overwrote: null };
    }
    case "event": {
      const eventId = await api.createEvent(
        change.time
          ? {
              title: change.title,
              allDay: false,
              startUtc: localToUtc(change.date, change.time, timezone),
              endUtc: new Date(
                Date.parse(localToUtc(change.date, change.time, timezone)) + EVENT_MINUTES * 60_000
              ).toISOString(),
              tzid: timezone,
            }
          : {
              title: change.title,
              allDay: true,
              startDate: change.date,
              endDate: addDays(change.date, 1),
            }
      );
      record({ type: "event", eventId });
      if (change.memberIds.length) await api.assignEvent(eventId, change.memberIds);
      return { change, replaced: [], overwrote: null };
    }
    case "note": {
      const previous = (await api.note(change.memberId, change.date))?.text ?? null;
      await api.putNote({ memberId: change.memberId, date: change.date, text: change.text });
      record({
        type: "note",
        memberId: change.memberId,
        date: change.date,
        written: change.text,
        previous,
      });
      return { change, replaced: [], overwrote: previous };
    }
  }
}

export type ItemOutcome = "reverted" | "changed" | "gone";

/** Revert one item, leaving it alone when someone changed or removed it since. */
async function revert(api: Marplanner, item: UndoItem): Promise<ItemOutcome> {
  switch (item.type) {
    case "meal": {
      const deleted = await api.deleteMeal(item.entryId);
      for (const entryId of item.skipped) await api.restorePlanned(entryId, item.date);
      return deleted ? "reverted" : "gone";
    }
    case "event":
      return (await api.deleteEvent(item.eventId)) ? "reverted" : "gone";
    case "note": {
      const current = await api.note(item.memberId, item.date);
      if (!current) return item.previous === null ? "gone" : "changed";
      if (current.text !== item.written) return "changed";
      if (item.previous === null) await api.deleteNote(item.memberId, item.date);
      else await api.putNote({ memberId: item.memberId, date: item.date, text: item.previous });
      return "reverted";
    }
  }
}

/** Save every change, or none: on a failure the calls already made are reverted. */
export async function applyBatch(
  api: Marplanner,
  changes: readonly Change[],
  timezone: string,
  nowMs: number = Date.now()
): Promise<{ batch: Batch; saved: Saved[] }> {
  const items: UndoItem[] = [];
  const saved: Saved[] = [];
  try {
    for (const change of changes) {
      saved.push(await apply(api, change, timezone, (item) => items.push(item)));
    }
  } catch (error) {
    for (const item of [...items].reverse()) {
      try {
        await revert(api, item);
      } catch {
        // Best effort: the reply already says the batch failed.
      }
    }
    throw new BatchError(error);
  }
  return {
    batch: { id: nowMs.toString(36), createdAt: nowMs, items, undone: false },
    saved,
  };
}

export async function undoBatch(
  api: Marplanner,
  batch: Batch
): Promise<{ item: UndoItem; outcome: ItemOutcome }[]> {
  const results: { item: UndoItem; outcome: ItemOutcome }[] = [];
  for (const item of [...batch.items].reverse()) {
    results.push({ item, outcome: await revert(api, item) });
  }
  return results.reverse();
}
