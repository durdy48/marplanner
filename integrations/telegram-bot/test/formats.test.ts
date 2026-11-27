import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import {
  createIppPrinter,
  decodeResponse,
  encodeRequest,
  httpUrl,
  IppError,
  JobState,
  Operation,
} from "../src/ipp.ts";
import { pdfFromPages } from "../src/pdf.ts";
import { decodePng, encodePng, PngError } from "../src/png.ts";
import { encodeRow, PWG_HEADER_BYTES, pwgDocument, type PwgPage, SGRAY } from "../src/pwg.ts";
import { A4_MARGIN_MM, layoutSheet, pageRenderer, pageSize, renderPage } from "../src/sheet.ts";
import { slipPng } from "./fakes.ts";

/** A hand-built PNG, to exercise colour types and filters encodePng never writes. */
function rawPng(
  width: number,
  height: number,
  colorType: number,
  bitDepth: number,
  lines: number[][]
) {
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
    return Buffer.concat([head, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = bitDepth;
  header[9] = colorType;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(lines.flat()))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Decodes one PWG-coded row back to pixels. */
function decodeRow(bytes: Buffer, offset: number, width: number): { row: number[]; next: number } {
  const row: number[] = [];
  let i = offset;
  while (row.length < width) {
    const n = bytes[i++];
    if (n < 128) {
      for (let k = 0; k <= n; k += 1) row.push(bytes[i]);
      i += 1;
    } else {
      for (let k = 0; k < 257 - n; k += 1) row.push(bytes[i++]);
    }
  }
  return { row, next: i };
}

describe("PNG", () => {
  it("round-trips an 8-bit grey image", () => {
    const image = { width: 3, height: 2, grey: new Uint8Array([0, 128, 255, 10, 20, 30]) };
    assert.deepEqual(decodePng(encodePng(image)), image);
  });

  it("undoes every filter type and reads RGB, RGBA and 1-bit grey", () => {
    // Grey 2x5, one row per filter: none, sub, up, average, paeth.
    const grey = rawPng(2, 5, 0, 8, [
      [0, 10, 20],
      [1, 30, 5],
      [2, 1, 1],
      [3, 10, 10],
      [4, 0, 0],
    ]);
    assert.deepEqual([...decodePng(grey).grey], [10, 20, 30, 35, 31, 36, 25, 40, 25, 40]);

    const rgb = rawPng(2, 1, 2, 8, [[0, 255, 255, 255, 0, 0, 0]]);
    assert.deepEqual([...decodePng(rgb).grey], [255, 0]);

    // A transparent pixel reads as paper.
    const rgba = rawPng(2, 1, 6, 8, [[0, 0, 0, 0, 0, 0, 0, 0, 255]]);
    assert.deepEqual([...decodePng(rgba).grey], [255, 0]);

    const bits = rawPng(4, 1, 0, 1, [[0, 0b10100000]]);
    assert.deepEqual([...decodePng(bits).grey], [255, 0, 255, 0]);
  });

  it("refuses what it cannot read", () => {
    assert.throws(() => decodePng(Buffer.from("not a png")), PngError);
    assert.throws(() => decodePng(rawPng(1, 1, 3, 8, [[0, 0]])), PngError);
  });
});

describe("A4 sheet", () => {
  it("lays a stored slip out in columns and draws it at any resolution", () => {
    const sheet = layoutSheet(decodePng(slipPng(6, 300)));
    assert.equal(sheet.layout.pages.length, 1);
    assert.equal(sheet.layout.pages[0].length, 2);
    assert.deepEqual(pageSize(600), { width: 4961, height: 7016 });
    const page = renderPage(sheet, 0, 150);
    assert.deepEqual([page.width, page.height], [1240, 1754]);
    // The top margin is blank; the first header band starts just below it.
    const marginRows = Math.floor((A4_MARGIN_MM / 25.4) * 150);
    assert.ok(page.grey.subarray(0, marginRows * page.width).every((value) => value === 255));
    assert.ok(page.grey.some((value) => value === 0));
  });

  it("draws a 600 dpi page row by row, the same as the whole page", () => {
    const sheet = layoutSheet(decodePng(slipPng(3, 300)));
    const whole = renderPage(sheet, 0, 72);
    const rows = pageRenderer(sheet, 0, 72);
    const row = new Uint8Array(rows.width);
    rows.row(100, row);
    assert.deepEqual(row, whole.grey.subarray(100 * whole.width, 101 * whole.width));
  });
});

describe("PWG raster", () => {
  it("codes runs and literals so that they decode back", () => {
    const row = new Uint8Array([255, 255, 255, 0, 10, 20, 30, 30, 7, ...new Array(300).fill(9), 1]);
    const bytes: number[] = [];
    encodeRow(row, bytes);
    assert.deepEqual(decodeRow(Buffer.from(bytes), 0, row.length).row, [...row]);
  });

  it("writes the sync word, an sGray page header and line-repeated rows", () => {
    const rows = [
      [255, 255, 255, 255],
      [255, 255, 255, 255],
      [0, 1, 2, 3],
    ];
    const page: PwgPage = { width: 4, height: 3, row: (y, out) => out.set(rows[y]) };
    const document = pwgDocument([page], {
      dpi: 600,
      pageSizePt: [595, 842],
      pageSizeName: "iso_a4_210x297mm",
    });
    assert.equal(document.toString("latin1", 0, 4), "RaS2");
    const header = document.subarray(4, 4 + PWG_HEADER_BYTES);
    assert.equal(header.toString("latin1", 0, 9), "PwgRaster");
    assert.equal(header.readUInt32BE(276), 600);
    assert.equal(header.readUInt32BE(372), 4);
    assert.equal(header.readUInt32BE(376), 3);
    assert.equal(header.readUInt32BE(400), SGRAY);
    assert.equal(header.toString("latin1", 1732, 1748), "iso_a4_210x297mm");
    // First group: two identical white rows (repeat byte 1); then the third row once.
    let offset = 4 + PWG_HEADER_BYTES;
    assert.equal(document[offset], 1);
    let decoded = decodeRow(document, offset + 1, 4);
    assert.deepEqual(decoded.row, rows[0]);
    offset = decoded.next;
    assert.equal(document[offset], 0);
    decoded = decodeRow(document, offset + 1, 4);
    assert.deepEqual(decoded.row, rows[2]);
    assert.equal(decoded.next, document.length);
  });
});

describe("PDF", () => {
  it("writes one A4 page per image with a cross-reference table that points at each object", () => {
    const page = { width: 2, height: 2, grey: new Uint8Array([0, 255, 255, 0]) };
    const pdf = pdfFromPages([page, page]).toString("latin1");
    assert.match(pdf, /\/Count 2/);
    const xref = Number(/startxref\n(\d+)/.exec(pdf)?.[1]);
    assert.ok(pdf.startsWith("xref", xref));
    const offsets = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((match) =>
      Number(match[1])
    );
    offsets.forEach((offset, index) => assert.ok(pdf.startsWith(`${index + 1} 0 obj`, offset)));
  });
});

describe("IPP", () => {
  it("encodes requests and decodes responses, including multi-valued attributes", () => {
    const request = encodeRequest(Operation.GetJobAttributes, 7, [
      {
        tag: 0x01,
        attributes: [
          { tag: 0x47, name: "attributes-charset", values: ["utf-8"] },
          { tag: 0x21, name: "job-id", values: [42] },
          { tag: 0x44, name: "requested-attributes", values: ["job-state", "job-state-reasons"] },
        ],
      },
    ]);
    assert.equal(request.readUInt16BE(0), 0x0200);
    assert.equal(request.readUInt16BE(2), Operation.GetJobAttributes);
    assert.equal(request.readUInt32BE(4), 7);
    assert.equal(request.at(-1), 0x03);
    // A request is shaped like a response: decode it back.
    const decoded = decodeResponse(request);
    assert.deepEqual(decoded.attributes, {
      "attributes-charset": ["utf-8"],
      "job-id": [42],
      "requested-attributes": ["job-state", "job-state-reasons"],
    });
  });

  it("prints, follows a job and reports IPP errors", async () => {
    const sent: Buffer[] = [];
    const reply = (
      status: number,
      attributes: { tag: number; name: string; values: (string | number)[] }[]
    ) => {
      const body = encodeRequest(0, 1, [{ tag: 0x02, attributes }]);
      body.writeUInt16BE(status, 2);
      return body;
    };
    const answers = [
      reply(0, [{ tag: 0x21, name: "job-id", values: [12] }]),
      reply(0, [
        { tag: 0x23, name: "job-state", values: [JobState.completed] },
        { tag: 0x44, name: "job-state-reasons", values: ["job-completed-successfully"] },
      ]),
      reply(0x040a, []),
    ];
    const printer = createIppPrinter("ipp://printer.local:631/ipp/print", async (url, body) => {
      assert.equal(url, "http://printer.local:631/ipp/print");
      sent.push(body);
      return answers.shift()!;
    });
    const jobId = await printer.printJob(Buffer.from("RaS2"), {
      jobName: "Ana",
      documentFormat: "image/pwg-raster",
      media: "iso_a4_210x297mm",
      colorMode: "monochrome",
    });
    assert.equal(jobId, 12);
    assert.equal(sent[0].subarray(-4).toString("latin1"), "RaS2");
    assert.deepEqual(await printer.jobState(12), {
      state: JobState.completed,
      reasons: ["job-completed-successfully"],
    });
    await assert.rejects(
      printer.printerState(),
      (error: unknown) => error instanceof IppError && error.status === 0x040a
    );

    const down = createIppPrinter("ipp://printer.local/ipp/print", async () => {
      throw new Error("connect ECONNREFUSED");
    });
    await assert.rejects(
      down.printerState(),
      (error: unknown) => error instanceof IppError && error.status === 0
    );
    assert.equal(httpUrl("ipps://p:631/x"), "https://p:631/x");
  });
});
