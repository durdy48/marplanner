/** The briefing on A4, laid out exactly as Admin → Briefings → "Print on A4" does: the same
 * `a4Layout.ts` cuts the stored slip between blocks into two to four columns on one side of the
 * page. Here the page is drawn as a raster at any resolution (a preview image, a PDF for the
 * phone, PWG raster for the printer) instead of by the browser's print layout. */

import {
  A4_GAP_MM,
  classifyRows,
  fitSlip,
  type SlipSheet,
} from "../../../src/client/daily-briefing/admin/a4Layout.ts";
import type { GreyImage } from "./png.ts";

export const A4_WIDTH_MM = 210;
export const A4_HEIGHT_MM = 297;
/** The page padding of the browser sheet (globals.css `.briefing-a4-page`). */
export const A4_MARGIN_MM = 10;
const MM_PER_INCH = 25.4;

export interface A4Sheet {
  slip: GreyImage;
  layout: SlipSheet;
}

/** Lays the stored slip out on A4. */
export function layoutSheet(slip: GreyImage): A4Sheet {
  // classifyRows reads RGBA, like the canvas pixels in the browser.
  const rgba = new Uint8ClampedArray(slip.width * slip.height * 4);
  for (let i = 0; i < slip.grey.length; i += 1) {
    const value = slip.grey[i];
    rgba[i * 4] = value;
    rgba[i * 4 + 1] = value;
    rgba[i * 4 + 2] = value;
    rgba[i * 4 + 3] = 255;
  }
  return { slip, layout: fitSlip(classifyRows(rgba, slip.width, slip.height), slip.width) };
}

export function pageSize(dpi: number): { width: number; height: number } {
  return {
    width: Math.round((A4_WIDTH_MM / MM_PER_INCH) * dpi),
    height: Math.round((A4_HEIGHT_MM / MM_PER_INCH) * dpi),
  };
}

/** Draws page rows one at a time, so a 600 dpi page never has to sit in memory whole. */
export function pageRenderer(sheet: A4Sheet, pageIndex: number, dpi: number) {
  const { slip, layout } = sheet;
  const segments = layout.pages[pageIndex] ?? [];
  const { width, height } = pageSize(dpi);
  const mmPerPixel = MM_PER_INCH / dpi;
  // For each page column: which slip column (or -1) and which segment it shows.
  const column = new Int16Array(width).fill(-1);
  const slipX = new Int32Array(width);
  for (let x = 0; x < width; x += 1) {
    const mm = (x + 0.5) * mmPerPixel;
    for (let i = 0; i < segments.length; i += 1) {
      const left = A4_MARGIN_MM + i * (layout.columnWidthMm + A4_GAP_MM);
      if (mm >= left && mm < left + layout.columnWidthMm) {
        column[x] = i;
        slipX[x] = Math.min(slip.width - 1, Math.floor((mm - left) / layout.mmPerRow));
        break;
      }
    }
  }
  return {
    width,
    height,
    /** Fills `out` (length `width`) with row `y`: 0 black … 255 white. */
    row(y: number, out: Uint8Array): void {
      out.fill(255);
      const mmY = (y + 0.5) * mmPerPixel - A4_MARGIN_MM;
      if (mmY < 0) return;
      const offset = Math.floor(mmY / layout.mmPerRow);
      for (let x = 0; x < width; x += 1) {
        const i = column[x];
        if (i < 0) continue;
        const segment = segments[i];
        if (offset >= segment.height) continue;
        out[x] = slip.grey[(segment.top + offset) * slip.width + slipX[x]];
      }
    },
  };
}

/** One whole page as an image, for the preview and the PDF. */
export function renderPage(sheet: A4Sheet, pageIndex: number, dpi: number): GreyImage {
  const page = pageRenderer(sheet, pageIndex, dpi);
  const grey = new Uint8Array(page.width * page.height);
  for (let y = 0; y < page.height; y += 1) {
    page.row(y, grey.subarray(y * page.width, (y + 1) * page.width));
  }
  return { width: page.width, height: page.height, grey };
}
