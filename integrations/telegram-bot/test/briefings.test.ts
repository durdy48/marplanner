import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PRINT_WATCH_MS } from "../src/briefings.ts";
import { calls, PAPA, press, setup, STRANGER, text } from "./harness.ts";

const TODAY = "2026-11-27";
const png = (label: string) => ({ kind: "png" as const, png: new Blob([label]) });

describe("briefings from the chat", () => {
  it("lists the members with a briefing, with view, regenerate and print buttons", async () => {
    const { bot, telegram } = setup();
    await bot.handle(text(PAPA, "/resumenes"));
    const menu = telegram.last();
    assert.equal(menu.html, "<b>Resúmenes del viernes, 27 de noviembre</b>");
    assert.deepEqual(menu.keyboard, [
      [
        { text: "👁️ Ana", callback_data: `bv:m-ana:${TODAY}` },
        { text: "🔄 Regenerar", callback_data: `br:m-ana:${TODAY}` },
        { text: "🖨️ Imprimir", callback_data: `bp:m-ana:${TODAY}` },
      ],
      [
        { text: "👁️ Leo", callback_data: `bv:m-leo:${TODAY}` },
        { text: "🔄 Regenerar", callback_data: `br:m-leo:${TODAY}` },
        { text: "🖨️ Imprimir", callback_data: `bp:m-leo:${TODAY}` },
      ],
      [
        { text: "🖨️ Imprimir todos", callback_data: `bP:${TODAY}` },
        { text: "🔄 Regenerar todos", callback_data: `bR:${TODAY}` },
      ],
      [{ text: "Mañana →", callback_data: "bm:2026-11-28" }],
    ]);
  });

  it("switches the menu to tomorrow and back", async () => {
    const { bot, telegram } = setup();
    await bot.handle(press(PAPA, "bm:2026-11-28"));
    assert.equal(telegram.last().html, "<b>Resúmenes del sábado, 28 de noviembre</b>");
    assert.deepEqual(telegram.last().keyboard?.at(-1), [
      { text: "← Hoy", callback_data: `bm:${TODAY}` },
    ]);
  });

  it("says so when nobody has the briefing switched on", async () => {
    const { bot, api, telegram } = setup();
    api.briefingIds.clear();
    await bot.handle(text(PAPA, "/resumenes"));
    assert.match(telegram.last().html, /Nadie tiene el resumen diario activado/);
  });

  it("opens the menu from a written request too", async () => {
    const { bot, telegram } = setup([calls({ name: "show_briefings", args: { date: TODAY } })]);
    await bot.handle(text(PAPA, "enséñame los resúmenes"));
    assert.match(telegram.last().html, /Resúmenes del viernes/);
  });

  it("sends the stored image with print and regenerate buttons", async () => {
    const { bot, api, telegram } = setup();
    api.previews.set(`m-ana@${TODAY}`, png("ana"));
    await bot.handle(press(PAPA, `bv:m-ana:${TODAY}`));
    const photo = telegram.last();
    assert.equal(await photo.photo?.text(), "ana");
    assert.equal(photo.html, "<b>Ana</b> · Viernes, 27 de noviembre");
    assert.deepEqual(photo.keyboard, [
      [
        { text: "🖨️ Imprimir", callback_data: `bp:m-ana:${TODAY}` },
        { text: "🔄 Regenerar", callback_data: `br:m-ana:${TODAY}` },
      ],
    ]);
  });

  it("waits for an image that is still being drawn", async () => {
    const { bot, api, telegram } = setup();
    let asked = 0;
    api.briefingPreview = async () => (++asked < 3 ? { kind: "rendering" } : png("late"));
    await bot.handle(press(PAPA, `bv:m-ana:${TODAY}`));
    assert.equal(asked, 3);
    assert.equal(await telegram.last().photo?.text(), "late");
  });

  it("offers to generate a missing briefing and to regenerate one without an image", async () => {
    const { bot, api, telegram } = setup();
    await bot.handle(press(PAPA, `bv:m-ana:${TODAY}`));
    assert.match(telegram.last().html, /Ana aún no tiene resumen/);
    assert.deepEqual(telegram.last().keyboard, [
      [{ text: "Generar", callback_data: `br:m-ana:${TODAY}` }],
    ]);

    api.previews.set(`m-leo@${TODAY}`, { kind: "no-raster" });
    await bot.handle(press(PAPA, `bv:m-leo:${TODAY}`));
    assert.match(telegram.last().html, /no tiene imagen/);
  });

  it("regenerates one briefing and shows the new image", async () => {
    const { bot, api, telegram } = setup();
    await bot.handle(press(PAPA, `br:m-leo:${TODAY}`));
    assert.deepEqual(api.generated, [`m-leo@${TODAY}`]);
    assert.equal(await telegram.last().photo?.text(), "png m-leo");
  });

  it("says when a member's briefing is paused that day", async () => {
    const { bot, api, telegram } = setup();
    api.pausedIds.add("m-ana");
    await bot.handle(press(PAPA, `br:m-ana:${TODAY}`));
    assert.equal(telegram.last().html, "Ana tiene el resumen en pausa ese día.");
  });

  it("regenerates every briefing and sends the menu again", async () => {
    const { bot, api, telegram } = setup();
    await bot.handle(press(PAPA, `bR:${TODAY}`));
    assert.deepEqual(api.generated.sort(), [`m-ana@${TODAY}`, `m-leo@${TODAY}`]);
    assert.equal(telegram.sent.at(-2)?.html, "Resúmenes regenerados.");
    assert.match(telegram.last().html, /Resúmenes del viernes/);
  });

  it("queues a print and reports when the kiosk has printed it", async () => {
    const { bot, api, telegram, logs } = setup();
    api.previews.set(`m-ana@${TODAY}`, png("ana"));
    api.jobStates.set("job-m-ana", ["pending", "claimed", "printed"]);
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    assert.equal(telegram.last().html, "Enviado a la impresora: Ana. Te aviso cuando salga.");
    await bot.idle();
    assert.equal(telegram.last().html, "🖨️ Impreso: Ana.");
    assert.ok(logs.some((entry) => entry.event === "print" && entry.printed === 1));
  });

  it("prints everyone's briefing and reports them together", async () => {
    const { bot, api, telegram } = setup();
    api.previews.set(`m-ana@${TODAY}`, png("ana"));
    api.previews.set(`m-leo@${TODAY}`, png("leo"));
    await bot.handle(press(PAPA, `bP:${TODAY}`));
    await bot.idle();
    assert.deepEqual(api.printed, [`m-ana@${TODAY}`, `m-leo@${TODAY}`]);
    assert.equal(telegram.last().html, "🖨️ Impreso: Ana, Leo.");
  });

  it("tells the parent when the tablet has not picked the job up in three minutes", async () => {
    const { bot, api, telegram } = setup();
    api.previews.set(`m-ana@${TODAY}`, png("ana"));
    api.jobStates.set("job-m-ana", ["pending"]);
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    await bot.idle();
    assert.match(telegram.last().html, /^La tablet no ha recogido Ana en 3 minutos/);
    assert.ok(PRINT_WATCH_MS === 180_000);
  });

  it("reports a failed print with its reason", async () => {
    const { bot, api, telegram } = setup();
    api.previews.set(`m-ana@${TODAY}`, png("ana"));
    api.jobStates.set("job-m-ana", ["failed"]);
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    await bot.idle();
    assert.equal(telegram.last().html, "No se pudo imprimir el resumen de Ana (paper).");
  });

  it("refuses to print a missing briefing, or while printing is off", async () => {
    const { bot, api, telegram } = setup();
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    assert.match(telegram.last().html, /Ana aún no tiene resumen/);

    api.previews.set(`m-ana@${TODAY}`, png("ana"));
    api.printingActive = false;
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    assert.equal(telegram.last().html, "La impresión está desactivada en Marplanner.");
    assert.equal(api.printed.length, 0);
  });

  it("shows the current menu when a member is no longer in the briefing", async () => {
    const { bot, api, telegram } = setup();
    api.briefingIds.delete("m-leo");
    await bot.handle(press(PAPA, `bv:m-leo:${TODAY}`));
    assert.match(telegram.last().html, /Resúmenes del viernes/);
    assert.equal(telegram.last().keyboard?.length, 2);
  });

  it("ignores briefing buttons from anyone not listed, and malformed ones", async () => {
    const { bot, api, telegram } = setup();
    await bot.handle(press(STRANGER, `bP:${TODAY}`));
    await bot.handle(press(PAPA, "bP:2026-02-30"));
    await bot.handle(press(PAPA, "bx:whatever"));
    assert.equal(api.printed.length, 0);
    assert.equal(telegram.sent.length, 0);
  });

  it("answers /hoy with today's plan and a button to the briefings", async () => {
    const { bot, api, telegram } = setup();
    api.notes.set(`m-ana@${TODAY}`, "Flauta");
    await bot.handle(text(PAPA, "/hoy"));
    assert.match(telegram.last().html, /Viernes, 27 de noviembre[\s\S]*Ana: Flauta/);
    assert.deepEqual(telegram.last().keyboard, [
      [{ text: "📄 Resúmenes", callback_data: `bm:${TODAY}` }],
    ]);
  });

  it("handles member ids that contain colons", async () => {
    const { bot, api, telegram } = setup();
    api.members = [{ id: "demo:member:ana", displayName: "Ana", lifecycle: "active" }];
    api.briefingIds = new Set(["demo:member:ana"]);
    api.previews.set(`demo:member:ana@${TODAY}`, png("demo"));
    await bot.handle(press(PAPA, `bv:demo:member:ana:${TODAY}`));
    assert.equal(await telegram.last().photo?.text(), "demo");
  });
});
