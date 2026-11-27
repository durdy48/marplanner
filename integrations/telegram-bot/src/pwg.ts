/** PWG Raster (PWG 5102.4), the page format of IPP Everywhere and Mopria printers: an 8-bit
 * greyscale (`sgray_8`) page at the printer's resolution, rows compressed with the format's
 * line-repeat and pixel run-length coding. */

export const PWG_SYNC = "RaS2";
export const PWG_HEADER_BYTES = 1796;
/** PWG colour space code for sGray (CUPS_CSPACE_SW). */
export const SGRAY = 18;

export interface PwgPage {
  width: number;
  height: number;
  /** Fills `out` with row `y`, 0 black … 255 white. */
  row(y: number, out: Uint8Array): void;
}

export interface PwgOptions {
  dpi: number;
  /** Page size in points, e.g. [595, 842] for A4. */
  pageSizePt: [number, number];
  pageSizeName: string;
}

export function pwgHeader(page: PwgPage, options: PwgOptions, totalPages: number): Buffer {
  const header = Buffer.alloc(PWG_HEADER_BYTES);
  header.write("PwgRaster", 0, "latin1");
  const u32 = (offset: number, value: number) => header.writeUInt32BE(value >>> 0, offset);
  u32(276, options.dpi); // HWResolution
  u32(280, options.dpi);
  u32(340, 1); // NumCopies
  u32(352, options.pageSizePt[0]); // PageSize
  u32(356, options.pageSizePt[1]);
  u32(372, page.width); // Width
  u32(376, page.height); // Height
  u32(384, 8); // BitsPerColor
  u32(388, 8); // BitsPerPixel
  u32(392, page.width); // BytesPerLine
  u32(396, 0); // ColorOrder: chunky
  u32(400, SGRAY); // ColorSpace
  u32(420, 1); // NumColors
  u32(452, totalPages); // TotalPageCount
  u32(456, 1); // CrossFeedTransform
  u32(460, 1); // FeedTransform
  u32(464, 0); // ImageBoxLeft
  u32(468, 0); // ImageBoxTop
  u32(472, page.width); // ImageBoxRight
  u32(476, page.height); // ImageBoxBottom
  u32(480, 0x00ffffff); // AlternatePrimary: white
  header.write(options.pageSizeName, 1732, "latin1");
  return header;
}

/** One row in PWG's pixel coding: runs of 1–128 equal pixels as (n − 1, pixel), and literal
 * stretches of 2–128 pixels as (257 − n, pixels…). */
export function encodeRow(row: Uint8Array, out: number[]): void {
  let x = 0;
  while (x < row.length) {
    let run = 1;
    while (x + run < row.length && run < 128 && row[x + run] === row[x]) run += 1;
    if (run > 1 || x + 1 === row.length) {
      out.push(run - 1, row[x]);
      x += run;
      continue;
    }
    // Literal: up to the next pair of equal pixels.
    let literal = 1;
    while (
      x + literal < row.length &&
      literal < 128 &&
      !(x + literal + 1 < row.length && row[x + literal] === row[x + literal + 1])
    ) {
      literal += 1;
    }
    if (literal === 1) {
      out.push(0, row[x]);
    } else {
      out.push(257 - literal);
      for (let i = 0; i < literal; i += 1) out.push(row[x + i]);
    }
    x += literal;
  }
}

/** A whole PWG Raster document. */
export function pwgDocument(pages: readonly PwgPage[], options: PwgOptions): Buffer {
  const parts: Buffer[] = [Buffer.from(PWG_SYNC, "latin1")];
  for (const page of pages) {
    parts.push(pwgHeader(page, options, pages.length));
    let previous = new Uint8Array(page.width);
    let current = new Uint8Array(page.width);
    let repeat = 0;
    let bytes: number[] = [];
    const flush = () => {
      bytes.push(repeat - 1);
      encodeRow(previous, bytes);
      parts.push(Buffer.from(bytes));
      bytes = [];
    };
    for (let y = 0; y < page.height; y += 1) {
      page.row(y, current);
      if (repeat > 0 && repeat < 256 && Buffer.compare(previous, current) === 0) {
        repeat += 1;
        continue;
      }
      if (repeat > 0) flush();
      [previous, current] = [current, previous];
      repeat = 1;
    }
    if (repeat > 0) flush();
  }
  return Buffer.concat(parts);
}
