import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type BotDeps, createBot } from "../src/bot.ts";
import type { ChatTurn, InterpretContext, Interpretation } from "../src/llm.ts";
import { ModelError } from "../src/llm.ts";
import { memoryState } from "../src/state.ts";
import type { Update } from "../src/telegram.ts";
import { FakeApi, FakeTelegram } from "./fakes.ts";

const PAPA = 111;
const STRANGER = 999;
// Friday 27 November 2026, 10:00 in Madrid.
const NOW = Date.parse("2026-11-27T09:00:00Z");

function setup(answers: Interpretation[] = []) {
  const api = new FakeApi();
  const telegram = new FakeTelegram();
  const state = memoryState();
  const logs: Record<string, unknown>[] = [];
  const seen: { context: InterpretContext; turns: ChatTurn[] }[] = [];
  const transcribed: string[] = [];
  const deps: BotDeps = {
    telegram,
    api,
    state,
    allowedUsers: new Set([PAPA]),
    async interpret(context, turns) {
      seen.push({ context, turns: [...turns] });
      const next = answers.shift();
      if (!next) throw new Error("unexpected model call");
      return next;
    },
    async transcribe(audio) {
      const text = await audio.text();
      transcribed.push(text);
      return text;
    },
    now: () => NOW,
    log: (entry) => logs.push(entry),
  };
  return { bot: createBot(deps), api, telegram, state, logs, seen, transcribed };
}

let updateId = 0;
function text(from: number, value: string, chatType = "private"): Update {
  return {
    update_id: ++updateId,
    message: {
      message_id: updateId,
      from: { id: from },
      chat: { id: from, type: chatType },
      text: value,
    },
  };
}
function press(from: number, data: string, messageId = 1): Update {
  return {
    update_id: ++updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: from },
      data,
      message: { message_id: messageId, chat: { id: from, type: "private" } },
    },
  };
}
const calls = (...list: { name: string; args: Record<string, unknown> }[]): Interpretation => ({
  kind: "actions",
  calls: list,
});

describe("telegram bot", () => {
  it("ignores anyone not listed, and group chats, without calling anything", async () => {
    const { bot, api, telegram, seen } = setup();
    await bot.handle(text(STRANGER, "mañana cena pizza"));
    await bot.handle(text(PAPA, "mañana cena pizza", "group"));
    await bot.handle(press(STRANGER, "undo:x"));
    assert.equal(telegram.sent.length, 0);
    assert.equal(telegram.answered.length, 0);
    assert.equal(seen.length, 0);
    assert.equal(api.calls.length, 0);
  });

  it("saves a change, spells out the date and offers Undo", async () => {
    const { bot, api, telegram, state, seen, logs } = setup([
      calls({ name: "add_meal", args: { date: "2026-11-28", slot: "dinner", text: "Pizza" } }),
    ]);
    api.planned = [{ entryId: "plan-1", slot: "dinner", label: "Lentejas" }];
    await bot.handle(text(PAPA, "mañana cena pizza"));

    assert.equal(seen[0].context.today, "2026-11-27");
    assert.deepEqual(seen[0].context.members, ["Papá", "Mamá", "Ana", "Leo"]);
    const reply = telegram.last();
    assert.match(
      reply.html,
      /Cena del sábado, 28 de noviembre<\/b>: Pizza <i>\(en lugar de Lentejas\)<\/i>/
    );
    const batch = state.get().batches[String(PAPA)];
    assert.deepEqual(reply.buttons, [{ text: "Deshacer", callback_data: `undo:${batch.id}` }]);
    assert.ok(!JSON.stringify(logs).includes("pizza") && !JSON.stringify(logs).includes("Pizza"));
  });

  it("undoes the last change from its button, once", async () => {
    const { bot, api, telegram, state } = setup([
      calls({
        name: "add_appointment",
        args: { date: "2026-12-03", time: "17:00", title: "Dentista", members: ["Ana"] },
      }),
    ]);
    await bot.handle(text(PAPA, "Ana dentista el jueves a las 5"));
    assert.equal(api.saved.size, 1);
    const id = state.get().batches[String(PAPA)].id;

    await bot.handle(press(PAPA, `undo:${id}`, 42));
    assert.equal(api.saved.size, 0);
    assert.equal(telegram.last().html, "Deshecho.");
    assert.deepEqual(telegram.removed, [42]);

    await bot.handle(press(PAPA, `undo:${id}`, 42));
    assert.equal(telegram.last().html, "Eso ya se deshizo.");
  });

  it("refuses to undo from the button of an older change", async () => {
    const { bot, telegram } = setup([
      calls({ name: "set_note", args: { date: "2026-11-28", member: "Ana", text: "A" } }),
    ]);
    await bot.handle(text(PAPA, "nota para Ana: A"));
    await bot.handle(press(PAPA, "undo:older"));
    assert.equal(telegram.last().html, "Solo se puede deshacer el último cambio.");
  });

  it("undoes by message too, and says when there is nothing to undo", async () => {
    const { bot, telegram } = setup([calls({ name: "undo", args: {} })]);
    await bot.handle(text(PAPA, "deshaz lo último"));
    assert.equal(telegram.last().html, "No hay nada que deshacer.");
  });

  it("asks when a detail is missing and sends the answer with the earlier turns", async () => {
    const { bot, api, telegram, seen } = setup([
      calls({ name: "set_note", args: { date: "2026-11-28", member: "Lucía", text: "Chándal" } }),
      calls({ name: "set_note", args: { date: "2026-11-28", member: "Leo", text: "Chándal" } }),
    ]);
    await bot.handle(text(PAPA, "nota para Lucía: chándal"));
    assert.equal(telegram.last().html, "No sé quién es «Lucía». ¿Para quién es?");
    assert.equal(api.notes.size, 0);

    await bot.handle(text(PAPA, "Leo"));
    assert.deepEqual(
      seen[1].turns.map((turn) => turn.role),
      ["user", "assistant", "user"]
    );
    assert.equal(api.notes.get("m-leo@2026-11-28"), "Chándal");
  });

  it("answers a day query from the API without sending the day to the model", async () => {
    const { bot, api, telegram, seen } = setup([
      calls({ name: "show_day", args: { date: "2026-11-28" } }),
    ]);
    api.planned = [{ entryId: "plan-1", slot: "lunch", label: "Paella" }];
    api.notes.set("m-ana@2026-11-28", "Flauta");
    await bot.handle(text(PAPA, "¿qué hay mañana?"));
    const reply = telegram.last().html;
    assert.match(reply, /Sábado, 28 de noviembre/);
    assert.match(reply, /Comida: Paella/);
    assert.match(reply, /Ana: Flauta/);
    assert.ok(!JSON.stringify(seen).includes("Paella"));
  });

  it("transcribes a voice note and shows what it heard", async () => {
    const { bot, telegram, transcribed } = setup([
      calls({ name: "add_meal", args: { date: "2026-11-28", slot: "dinner", text: "Tortilla" } }),
    ]);
    telegram.files.set("voice-1", new Blob(["mañana cena tortilla"]));
    await bot.handle({
      update_id: ++updateId,
      message: {
        message_id: 7,
        from: { id: PAPA },
        chat: { id: PAPA, type: "private" },
        voice: { file_id: "voice-1", duration: 4 },
      },
    });
    assert.deepEqual(transcribed, ["mañana cena tortilla"]);
    assert.match(telegram.last().html, /^<i>«mañana cena tortilla»<\/i>\n\nGuardado:/);
  });

  it("refuses voice notes longer than two minutes before downloading them", async () => {
    const { bot, telegram, transcribed } = setup();
    await bot.handle({
      update_id: ++updateId,
      message: {
        message_id: 8,
        from: { id: PAPA },
        chat: { id: PAPA, type: "private" },
        voice: { file_id: "long", duration: 121 },
      },
    });
    assert.match(telegram.last().html, /demasiado larga/);
    assert.equal(transcribed.length, 0);
  });

  it("says which part failed and saves nothing", async () => {
    const limited = setup();
    limited.bot = createBot({
      telegram: limited.telegram,
      api: limited.api,
      state: limited.state,
      allowedUsers: new Set([PAPA]),
      interpret: async () => {
        throw new ModelError(429, "limit");
      },
      transcribe: async () => "",
      now: () => NOW,
      log: () => undefined,
    });
    await limited.bot.handle(text(PAPA, "mañana cena pizza"));
    assert.match(limited.telegram.last().html, /límite de uso/);

    const broken = setup([
      calls(
        { name: "add_meal", args: { date: "2026-11-28", slot: "dinner", text: "Pizza" } },
        {
          name: "add_appointment",
          args: { date: "2026-11-28", title: "Médico", members: ["Mamá"] },
        }
      ),
    ]);
    broken.api.failOn = "assignEvent";
    await broken.bot.handle(text(PAPA, "cena pizza y médico mamá"));
    assert.match(
      broken.telegram.last().html,
      /No puedo hablar con Marplanner.*No se ha guardado nada/
    );
    assert.equal(broken.api.oneoffs.size, 0);
    assert.equal(broken.api.saved.size, 0);
    assert.equal(broken.state.get().batches[String(PAPA)], undefined);
  });

  it("replies in English when the household language is English", async () => {
    const { bot, api, telegram } = setup([calls({ name: "undo", args: {} })]);
    api.language = "en";
    await bot.handle(text(PAPA, "undo"));
    assert.equal(telegram.last().html, "There is nothing to undo.");
  });

  it("escapes HTML in what people wrote", async () => {
    const { bot, telegram } = setup([
      calls({
        name: "add_meal",
        args: { date: "2026-11-28", slot: "dinner", text: "<b>pizza</b> & co" },
      }),
    ]);
    await bot.handle(text(PAPA, "x"));
    assert.match(telegram.last().html, /&lt;b&gt;pizza&lt;\/b&gt; &amp; co/);
  });
});
