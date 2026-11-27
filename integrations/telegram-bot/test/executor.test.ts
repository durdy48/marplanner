import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyBatch, BatchError, undoBatch } from "../src/executor.ts";
import { FakeApi } from "./fakes.ts";

const TZ = "Europe/Madrid";

describe("saving and undoing a batch", () => {
  it("saves a meal instead of the planned one, and undo puts the plan back", async () => {
    const api = new FakeApi();
    api.planned = [{ entryId: "plan-1", slot: "dinner", label: "Lentejas" }];
    const { batch, saved } = await applyBatch(
      api,
      [{ type: "meal", date: "2026-11-28", slot: "dinner", text: "Pizza", mode: "instead" }],
      TZ
    );
    assert.deepEqual(saved[0].replaced, ["Lentejas"]);
    assert.ok(api.skips.has("plan-1@2026-11-28"));
    assert.equal(api.oneoffs.size, 1);

    const results = await undoBatch(api, batch);
    assert.deepEqual(
      results.map((result) => result.outcome),
      ["reverted"]
    );
    assert.equal(api.oneoffs.size, 0);
    assert.equal(api.skips.size, 0);
  });

  it("leaves the planned meal alone for a meal 'as well'", async () => {
    const api = new FakeApi();
    api.planned = [{ entryId: "plan-1", slot: "dinner", label: "Lentejas" }];
    await applyBatch(
      api,
      [{ type: "meal", date: "2026-11-28", slot: "dinner", text: "Postre", mode: "also" }],
      TZ
    );
    assert.equal(api.skips.size, 0);
  });

  it("creates a timed appointment of one hour in household time, then assigns it", async () => {
    const api = new FakeApi();
    await applyBatch(
      api,
      [
        {
          type: "event",
          date: "2026-12-03",
          time: "17:00",
          title: "Dentista",
          memberIds: ["m-ana"],
        },
      ],
      TZ
    );
    const [event] = [...api.saved.values()];
    assert.deepEqual(event.input, {
      title: "Dentista",
      allDay: false,
      startUtc: "2026-12-03T16:00:00.000Z",
      endUtc: "2026-12-03T17:00:00.000Z",
      tzid: TZ,
    });
    assert.deepEqual(event.memberIds, ["m-ana"]);
  });

  it("creates an all-day appointment without a time", async () => {
    const api = new FakeApi();
    await applyBatch(
      api,
      [{ type: "event", date: "2026-12-31", time: null, title: "Nochevieja", memberIds: [] }],
      TZ
    );
    const [event] = [...api.saved.values()];
    assert.deepEqual(event.input, {
      title: "Nochevieja",
      allDay: true,
      startDate: "2026-12-31",
      endDate: "2027-01-01",
    });
    assert.ok(!api.calls.includes("assignEvent"));
  });

  it("restores the note a new note replaced, or deletes it when there was none", async () => {
    const api = new FakeApi();
    api.notes.set("m-ana@2026-11-28", "Antes");
    const first = await applyBatch(
      api,
      [{ type: "note", date: "2026-11-28", memberId: "m-ana", text: "Ahora" }],
      TZ
    );
    assert.equal(first.saved[0].overwrote, "Antes");
    await undoBatch(api, first.batch);
    assert.equal(api.notes.get("m-ana@2026-11-28"), "Antes");

    const second = await applyBatch(
      api,
      [{ type: "note", date: "2026-11-29", memberId: "m-ana", text: "Nueva" }],
      TZ
    );
    await undoBatch(api, second.batch);
    assert.equal(api.notes.has("m-ana@2026-11-29"), false);
  });

  it("does not overwrite a note someone changed after the bot wrote it", async () => {
    const api = new FakeApi();
    const { batch } = await applyBatch(
      api,
      [{ type: "note", date: "2026-11-28", memberId: "m-ana", text: "Bot" }],
      TZ
    );
    api.notes.set("m-ana@2026-11-28", "Editada a mano");
    const results = await undoBatch(api, batch);
    assert.equal(results[0].outcome, "changed");
    assert.equal(api.notes.get("m-ana@2026-11-28"), "Editada a mano");
  });

  it("reports an item removed in the meantime as gone", async () => {
    const api = new FakeApi();
    const { batch } = await applyBatch(
      api,
      [{ type: "event", date: "2026-11-28", time: null, title: "X", memberIds: [] }],
      TZ
    );
    api.saved.clear();
    const results = await undoBatch(api, batch);
    assert.equal(results[0].outcome, "gone");
  });

  it("reverts the calls already made when a later one fails, so nothing is half saved", async () => {
    const api = new FakeApi();
    api.planned = [{ entryId: "plan-1", slot: "dinner", label: "Lentejas" }];
    api.failOn = "assignEvent";
    await assert.rejects(
      applyBatch(
        api,
        [
          { type: "meal", date: "2026-11-28", slot: "dinner", text: "Pizza", mode: "instead" },
          {
            type: "event",
            date: "2026-11-28",
            time: "10:00",
            title: "Médico",
            memberIds: ["m-mama"],
          },
        ],
        TZ
      ),
      BatchError
    );
    assert.equal(api.oneoffs.size, 0);
    assert.equal(api.skips.size, 0);
    assert.equal(api.saved.size, 0);
  });
});
