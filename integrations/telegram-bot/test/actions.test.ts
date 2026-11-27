import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkCalls, type CheckContext, matchMember } from "../src/actions.ts";
import { MEMBERS } from "./fakes.ts";

const CONTEXT: CheckContext = {
  today: "2026-11-27",
  members: [...MEMBERS, { id: "m-inigo", displayName: "Íñigo Pérez", lifecycle: "active" }],
  mealsActive: true,
  notesActive: true,
};

describe("checking the model's tool calls", () => {
  it("matches member names without case or accents, by full name or first word", () => {
    assert.equal(matchMember("papa", CONTEXT.members).id, "m-papa");
    assert.equal(matchMember("INIGO", CONTEXT.members).id, "m-inigo");
    assert.equal(matchMember("íñigo pérez", CONTEXT.members).id, "m-inigo");
  });

  it("turns valid calls into changes, defaulting a meal to 'instead'", () => {
    const checked = checkCalls(
      [
        { name: "add_meal", args: { date: "2026-11-28", slot: "dinner", text: " pizza " } },
        {
          name: "add_appointment",
          args: {
            date: "2026-12-03",
            time: "17:00",
            title: "Dentista",
            members: ["ana", "Ana"],
          },
        },
        { name: "set_note", args: { date: "2026-11-27", member: "Leo", text: "Chándal" } },
      ],
      CONTEXT
    );
    assert.deepEqual(checked, {
      ok: true,
      plan: {
        kind: "changes",
        changes: [
          { type: "meal", date: "2026-11-28", slot: "dinner", text: "pizza", mode: "instead" },
          {
            type: "event",
            date: "2026-12-03",
            time: "17:00",
            title: "Dentista",
            memberIds: ["m-ana"],
          },
          { type: "note", date: "2026-11-27", memberId: "m-leo", text: "Chándal" },
        ],
      },
    });
  });

  it("treats an empty time as an all-day appointment", () => {
    const checked = checkCalls(
      [{ name: "add_appointment", args: { date: "2026-11-28", time: "", title: "Excursión" } }],
      CONTEXT
    );
    assert.ok(checked.ok && checked.plan.kind === "changes");
    assert.equal(checked.plan.changes[0].type === "event" && checked.plan.changes[0].time, null);
  });

  const refusals: [string, unknown[], CheckContext, string][] = [
    [
      "an unknown member",
      [{ name: "set_note", args: { date: "2026-11-28", member: "Lucía", text: "x" } }],
      CONTEXT,
      "unknownMember",
    ],
    [
      "a name two members share",
      [{ name: "set_note", args: { date: "2026-11-28", member: "Ju", text: "x" } }],
      {
        ...CONTEXT,
        members: [
          ...CONTEXT.members,
          { id: "a", displayName: "Ju Uno", lifecycle: "active" },
          { id: "b", displayName: "Ju Dos", lifecycle: "active" },
        ],
      },
      "ambiguousMember",
    ],
    [
      "a past date",
      [{ name: "add_meal", args: { date: "2026-11-26", slot: "dinner", text: "x" } }],
      CONTEXT,
      "pastDate",
    ],
    [
      "an impossible date",
      [{ name: "add_meal", args: { date: "2026-02-30", slot: "dinner", text: "x" } }],
      CONTEXT,
      "badDate",
    ],
    [
      "an unknown slot",
      [{ name: "add_meal", args: { date: "2026-11-28", slot: "brunch", text: "x" } }],
      CONTEXT,
      "badSlot",
    ],
    [
      "a malformed time",
      [{ name: "add_appointment", args: { date: "2026-11-28", time: "5pm", title: "x" } }],
      CONTEXT,
      "badTime",
    ],
    [
      "an empty text",
      [{ name: "add_meal", args: { date: "2026-11-28", slot: "dinner", text: "  " } }],
      CONTEXT,
      "emptyText",
    ],
    [
      "a meal while Meals is off",
      [{ name: "add_meal", args: { date: "2026-11-28", slot: "dinner", text: "x" } }],
      { ...CONTEXT, mealsActive: false },
      "mealsInactive",
    ],
    [
      "a note while Daily messages is off",
      [{ name: "set_note", args: { date: "2026-11-28", member: "Ana", text: "x" } }],
      { ...CONTEXT, notesActive: false },
      "notesInactive",
    ],
    [
      "a query mixed with a change",
      [
        { name: "show_day", args: { date: "2026-11-28" } },
        { name: "add_meal", args: { date: "2026-11-28", slot: "dinner", text: "x" } },
      ],
      CONTEXT,
      "oneThingAtATime",
    ],
    [
      "a tool that does not exist",
      [{ name: "delete_everything", args: {} }],
      CONTEXT,
      "unknownAction",
    ],
  ];
  for (const [label, calls, context, code] of refusals) {
    it(`asks instead of guessing on ${label}`, () => {
      const checked = checkCalls(calls as never, context);
      assert.equal(checked.ok, false);
      assert.equal(!checked.ok && checked.problem.code, code);
    });
  }

  it("recognises a day query and an undo on their own", () => {
    assert.deepEqual(checkCalls([{ name: "show_day", args: { date: "2026-11-20" } }], CONTEXT), {
      ok: true,
      plan: { kind: "show", date: "2026-11-20" },
    });
    assert.deepEqual(checkCalls([{ name: "undo", args: {} }], CONTEXT), {
      ok: true,
      plan: { kind: "undo" },
    });
  });
});
