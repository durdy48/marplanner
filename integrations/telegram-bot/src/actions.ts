/** Checks every tool call the model returns before anything touches the API (FR-006). A call
 * that fails a check becomes a question for the parent, never a guess. */

import { isCalendarDate, isClockTime } from "./dates.ts";
import type { ToolCall } from "./llm.ts";
import { SLOTS, type Member, type Slot } from "./marplanner.ts";

export type Change =
  | { type: "meal"; date: string; slot: Slot; text: string; mode: "instead" | "also" }
  | { type: "event"; date: string; time: string | null; title: string; memberIds: string[] }
  | { type: "note"; date: string; memberId: string; text: string };

export type Plan =
  | { kind: "changes"; changes: Change[] }
  | { kind: "show"; date: string }
  | { kind: "briefings"; date: string }
  | { kind: "undo" };

export type Problem =
  | { code: "unknownMember"; name: string }
  | { code: "ambiguousMember"; name: string; candidates: string[] }
  | { code: "badDate" }
  | { code: "pastDate"; date: string }
  | { code: "badSlot" }
  | { code: "badTime" }
  | { code: "emptyText" }
  | { code: "mealsInactive" }
  | { code: "notesInactive" }
  | { code: "oneThingAtATime" }
  | { code: "unknownAction" };

export type Checked = { ok: true; plan: Plan } | { ok: false; problem: Problem };

export interface CheckContext {
  today: string;
  members: readonly Member[];
  mealsActive: boolean;
  notesActive: boolean;
}

const MAX_TEXT = 500;

class Refusal extends Error {
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(problem.code);
    this.problem = problem;
  }
}

function fold(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The one active member a name refers to: the full display name, or its first word, compared
 * without case or accents. */
export function matchMember(name: string, members: readonly Member[]): Member {
  const wanted = fold(name);
  const exact = members.filter((member) => fold(member.displayName) === wanted);
  const found = exact.length
    ? exact
    : members.filter((member) => fold(member.displayName).split(" ")[0] === wanted);
  if (found.length === 1) return found[0];
  if (found.length === 0) throw new Refusal({ code: "unknownMember", name });
  throw new Refusal({
    code: "ambiguousMember",
    name,
    candidates: found.map((member) => member.displayName),
  });
}

function text(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed || trimmed.length > MAX_TEXT) throw new Refusal({ code: "emptyText" });
  return trimmed;
}

function date(value: unknown, today: string): string {
  if (typeof value !== "string" || !isCalendarDate(value)) throw new Refusal({ code: "badDate" });
  if (value < today) throw new Refusal({ code: "pastDate", date: value });
  return value;
}

function change(call: ToolCall, context: CheckContext): Change {
  const { args } = call;
  switch (call.name) {
    case "add_meal": {
      if (!context.mealsActive) throw new Refusal({ code: "mealsInactive" });
      const slot = args.slot;
      if (typeof slot !== "string" || !SLOTS.includes(slot as Slot)) {
        throw new Refusal({ code: "badSlot" });
      }
      return {
        type: "meal",
        date: date(args.date, context.today),
        slot: slot as Slot,
        text: text(args.text),
        mode: args.mode === "also" ? "also" : "instead",
      };
    }
    case "add_appointment": {
      const time =
        args.time === undefined || args.time === null || args.time === "" ? null : args.time;
      if (time !== null && (typeof time !== "string" || !isClockTime(time))) {
        throw new Refusal({ code: "badTime" });
      }
      const names = Array.isArray(args.members) ? args.members : [];
      const memberIds = [
        ...new Set(names.map((name) => matchMember(String(name), context.members).id)),
      ];
      return {
        type: "event",
        date: date(args.date, context.today),
        time,
        title: text(args.title),
        memberIds,
      };
    }
    case "set_note": {
      if (!context.notesActive) throw new Refusal({ code: "notesInactive" });
      return {
        type: "note",
        date: date(args.date, context.today),
        memberId: matchMember(String(args.member ?? ""), context.members).id,
        text: text(args.text),
      };
    }
    default:
      throw new Refusal({ code: "unknownAction" });
  }
}

export function checkCalls(calls: readonly ToolCall[], context: CheckContext): Checked {
  try {
    const single = calls.length === 1 ? calls[0] : null;
    const standalone = ["show_day", "show_briefings", "undo"];
    if (calls.some((call) => standalone.includes(call.name))) {
      if (!single) throw new Refusal({ code: "oneThingAtATime" });
      if (single.name === "undo") return { ok: true, plan: { kind: "undo" } };
      const value = single.args.date;
      if (typeof value !== "string" || !isCalendarDate(value)) {
        throw new Refusal({ code: "badDate" });
      }
      return {
        ok: true,
        plan: { kind: single.name === "show_briefings" ? "briefings" : "show", date: value },
      };
    }
    if (calls.length === 0) throw new Refusal({ code: "unknownAction" });
    return {
      ok: true,
      plan: { kind: "changes", changes: calls.map((call) => change(call, context)) },
    };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, problem: error.problem };
    throw error;
  }
}
