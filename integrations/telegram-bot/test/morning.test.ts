import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { morningDue } from "../src/morning.ts";
import { PAPA, setup } from "./harness.ts";

const MAMA = 222;
const TZ = "Europe/Madrid";
// Madrid is UTC+1 in November.
const at = (local: string) => Date.parse(`2026-11-27T${local}:00+01:00`);

describe("morning summary", () => {
  it("is due from the configured household time for three hours, once a day", () => {
    assert.equal(morningDue(at("09:29"), TZ, "09:30", null), null);
    assert.equal(morningDue(at("09:30"), TZ, "09:30", null), "2026-11-27");
    assert.equal(morningDue(at("12:29"), TZ, "09:30", "2026-11-26"), "2026-11-27");
    assert.equal(morningDue(at("12:30"), TZ, "09:30", null), null);
    assert.equal(morningDue(at("10:00"), TZ, "09:30", "2026-11-27"), null);
  });

  it("sends today's plan to every listed parent once, with a button to the briefings", async () => {
    const { bot, api, telegram, state, setClock } = setup([], "09:30", [PAPA, MAMA]);
    api.notes.set("m-ana@2026-11-27", "Flauta");
    setClock(at("09:20"));
    await bot.tick();
    assert.equal(telegram.sent.length, 0);

    setClock(at("09:31"));
    await bot.tick();
    assert.deepEqual(
      telegram.sent.map((message) => message.chatId),
      [PAPA, MAMA]
    );
    assert.match(
      telegram.last().html,
      /^Buenos días\. Esto es lo de hoy:\n\n<b>Viernes, 27 de noviembre<\/b>[\s\S]*Ana: Flauta/
    );
    assert.deepEqual(telegram.last().keyboard, [
      [{ text: "📄 Resúmenes", callback_data: "bm:2026-11-27" }],
    ]);
    assert.equal(state.get().morningSent, "2026-11-27");

    setClock(at("10:15"));
    await bot.tick();
    assert.equal(telegram.sent.length, 2);
  });

  it("keeps going when one parent cannot be messaged yet", async () => {
    const { bot, telegram, logs, setClock } = setup([], "09:30", [PAPA, MAMA]);
    telegram.blocked.add(PAPA);
    setClock(at("09:31"));
    await bot.tick();
    assert.deepEqual(
      telegram.sent.map((message) => message.chatId),
      [MAMA]
    );
    assert.ok(
      logs.some(
        (entry) => entry.event === "morning" && entry.outcome === "failed" && entry.user === PAPA
      )
    );
  });

  it("does nothing when no time is configured", async () => {
    const { bot, api, telegram, setClock } = setup([], null);
    setClock(at("09:31"));
    await bot.tick();
    assert.equal(telegram.sent.length, 0);
    assert.equal(api.calls.length, 0);
  });
});
