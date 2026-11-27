import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PRINT_WATCH_MS } from "../src/briefings.ts";
import { JobState } from "../src/ipp.ts";
import { decodePng } from "../src/png.ts";
import { PWG_SYNC } from "../src/pwg.ts";
import { slipPreview } from "./fakes.ts";
import { calls, PAPA, press, setup, STRANGER, text } from "./harness.ts";

const TODAY = "2026-11-27";

async function pngSize(blob: Blob | undefined) {
  assert.ok(blob, "a photo was sent");
  const image = decodePng(new Uint8Array(await blob.arrayBuffer()));
  return [image.width, image.height];
}

describe("briefings from the chat, on A4", () => {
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

  it("sends the A4 sheet as an image, with print, PDF and regenerate buttons", async () => {
    const { bot, api, telegram } = setup();
    api.previews.set(`m-ana@${TODAY}`, slipPreview());
    await bot.handle(press(PAPA, `bv:m-ana:${TODAY}`));
    const photo = telegram.last();
    // A4 at 150 dpi.
    assert.deepEqual(await pngSize(photo.photo), [1240, 1754]);
    assert.equal(photo.html, "<b>Ana</b> · Viernes, 27 de noviembre");
    assert.deepEqual(photo.keyboard, [
      [
        { text: "🖨️ Imprimir", callback_data: `bp:m-ana:${TODAY}` },
        { text: "📄 PDF", callback_data: `bf:m-ana:${TODAY}` },
        { text: "🔄 Regenerar", callback_data: `br:m-ana:${TODAY}` },
      ],
    ]);
  });

  it("waits for a slip that is still being drawn", async () => {
    const { bot, api, telegram } = setup();
    let asked = 0;
    api.briefingPreview = async () => (++asked < 3 ? { kind: "rendering" } : slipPreview());
    await bot.handle(press(PAPA, `bv:m-ana:${TODAY}`));
    assert.equal(asked, 3);
    assert.ok(telegram.last().photo);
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

  it("sends the A4 sheet as a PDF to print from the phone", async () => {
    const { bot, api, telegram } = setup();
    api.previews.set(`m-ana@${TODAY}`, slipPreview());
    await bot.handle(press(PAPA, `bf:m-ana:${TODAY}`));
    const sent = telegram.last();
    assert.equal(sent.filename, "Ana-2026-11-27.pdf");
    assert.match(sent.html, /Compartir → Imprimir/);
    const pdf = Buffer.from(await sent.document!.arrayBuffer()).toString("latin1");
    assert.ok(pdf.startsWith("%PDF-1.4"));
    assert.match(pdf, /\/Count 1/);
    assert.match(pdf, /\/Width 2480 \/Height 3508/);
  });

  it("regenerates one briefing and shows the new sheet", async () => {
    const { bot, api, telegram } = setup();
    await bot.handle(press(PAPA, `br:m-leo:${TODAY}`));
    assert.deepEqual(api.generated, [`m-leo@${TODAY}`]);
    assert.ok(telegram.last().photo);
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

  it("prints the A4 sheet on the network printer and reports when it is out", async () => {
    const { bot, api, telegram, printer, logs } = setup();
    api.previews.set(`m-ana@${TODAY}`, slipPreview());
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    assert.equal(telegram.last().html, "Enviado a la impresora: Ana. Te aviso cuando salga.");
    const [job] = printer!.jobs;
    assert.deepEqual(job.options, {
      jobName: "Ana 2026-11-27",
      documentFormat: "image/pwg-raster",
      media: "iso_a4_210x297mm",
      colorMode: "monochrome",
    });
    assert.equal(job.document.toString("latin1", 0, 4), PWG_SYNC);
    // A4 at 600 dpi in the page header.
    assert.equal(job.document.readUInt32BE(4 + 372), 4961);
    assert.equal(job.document.readUInt32BE(4 + 376), 7016);
    await bot.idle();
    assert.equal(telegram.last().html, "🖨️ Impreso: Ana.");
    assert.ok(logs.some((entry) => entry.event === "print" && entry.printed === 1));
  });

  it("mentions low ink after printing", async () => {
    const { bot, api, telegram, printer } = setup();
    api.previews.set(`m-ana@${TODAY}`, slipPreview());
    printer!.printerReasons = ["marker-supply-low-warning"];
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    await bot.idle();
    assert.equal(
      telegram.last().html,
      "🖨️ Impreso: Ana.\nLa impresora avisa de que queda poca tinta."
    );
  });

  it("prints everyone's sheet and reports them together", async () => {
    const { bot, api, telegram, printer } = setup();
    api.previews.set(`m-ana@${TODAY}`, slipPreview());
    api.previews.set(`m-leo@${TODAY}`, slipPreview());
    await bot.handle(press(PAPA, `bP:${TODAY}`));
    await bot.idle();
    assert.deepEqual(
      printer!.jobs.map((job) => job.options.jobName),
      ["Ana 2026-11-27", "Leo 2026-11-27"]
    );
    assert.equal(telegram.last().html, "🖨️ Impreso: Ana, Leo.");
  });

  it("warns once when the printer stops, and when the job is still there after three minutes", async () => {
    const { bot, api, telegram, printer } = setup();
    api.previews.set(`m-ana@${TODAY}`, slipPreview());
    printer!.states = [JobState.stopped];
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    await bot.idle();
    const texts = telegram.sent.map((message) => message.html);
    assert.equal(texts.filter((html) => /se ha parado/.test(html)).length, 1);
    assert.match(texts.at(-1) ?? "", /^Ana sigue en la impresora después de 3 minutos/);
    assert.equal(PRINT_WATCH_MS, 180_000);
  });

  it("reports a cancelled or aborted job with its reasons", async () => {
    const { bot, api, telegram, printer } = setup();
    api.previews.set(`m-ana@${TODAY}`, slipPreview());
    printer!.states = [JobState.aborted];
    printer!.reasons = ["document-format-error"];
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    await bot.idle();
    assert.equal(telegram.last().html, "No se pudo imprimir Ana (document-format-error).");
  });

  it("says when the printer cannot be reached", async () => {
    const { bot, api, telegram, printer } = setup();
    api.previews.set(`m-ana@${TODAY}`, slipPreview());
    printer!.unreachable = true;
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    assert.match(telegram.last().html, /No encuentro la impresora/);
  });

  it("sends the PDF instead when no printer is configured", async () => {
    const { bot, api, telegram } = setup([], null, [PAPA], null);
    api.previews.set(`m-ana@${TODAY}`, slipPreview());
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    assert.match(telegram.sent.at(-2)?.html ?? "", /No hay impresora configurada/);
    assert.equal(telegram.last().filename, "Ana-2026-11-27.pdf");
  });

  it("refuses to print a missing briefing", async () => {
    const { bot, telegram, printer } = setup();
    await bot.handle(press(PAPA, `bp:m-ana:${TODAY}`));
    assert.match(telegram.last().html, /Ana aún no tiene resumen/);
    assert.equal(printer!.jobs.length, 0);
  });

  it("shows the current menu when a member is no longer in the briefing", async () => {
    const { bot, api, telegram } = setup();
    api.briefingIds.delete("m-leo");
    await bot.handle(press(PAPA, `bv:m-leo:${TODAY}`));
    assert.match(telegram.last().html, /Resúmenes del viernes/);
    assert.equal(telegram.last().keyboard?.length, 2);
  });

  it("handles member ids that contain colons", async () => {
    const { bot, api, telegram } = setup();
    api.members = [{ id: "demo:member:ana", displayName: "Ana", lifecycle: "active" }];
    api.briefingIds = new Set(["demo:member:ana"]);
    api.previews.set(`demo:member:ana@${TODAY}`, slipPreview());
    await bot.handle(press(PAPA, `bv:demo:member:ana:${TODAY}`));
    assert.ok(telegram.last().photo);
  });

  it("ignores briefing buttons from anyone not listed, and malformed ones", async () => {
    const { bot, telegram, printer } = setup();
    await bot.handle(press(STRANGER, `bP:${TODAY}`));
    await bot.handle(press(PAPA, "bP:2026-02-30"));
    await bot.handle(press(PAPA, "bx:whatever"));
    assert.equal(printer!.jobs.length, 0);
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
});
