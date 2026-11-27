/** Just enough PNG for the briefing: decode the stored slip (8-bit greyscale, as Marplanner
 * stores it; RGB, RGBA, grey+alpha and 1/2/4-bit grey are accepted too) and encode an 8-bit
 * greyscale page. Grey values are 0 (black) to 255 (white). */

import { crc32, deflateSync, inflateSync } from "node:zlib";

export interface GreyImage {
  width: number;
  height: number;
  /** One byte per pixel, row after row. */
  grey: Uint8Array;
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export class PngError extends Error {}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(bytes: Uint8Array): GreyImage {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw new PngError("not a PNG");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const data: Buffer[] = [];
  for (let offset = 8; offset + 8 <= buffer.length;) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8];
      colorType = body[9];
      if (body[12] !== 0) throw new PngError("interlaced PNG");
    } else if (type === "IDAT") {
      data.push(body);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!width || !height || !channels)
    throw new PngError(`unsupported PNG colour type ${colorType}`);
  if (bitDepth !== 8 && !(colorType === 0 && [1, 2, 4].includes(bitDepth))) {
    throw new PngError(`unsupported PNG bit depth ${bitDepth}`);
  }

  const raw = inflateSync(Buffer.concat(data));
  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const step = Math.max(1, bitsPerPixel >> 3);
  if (raw.length < height * (stride + 1)) throw new PngError("truncated PNG data");

  const grey = new Uint8Array(width * height);
  let previous = new Uint8Array(stride);
  let current = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i += 1) {
      const left = i >= step ? current[i - step] : 0;
      const up = previous[i];
      const upLeft = i >= step ? previous[i - step] : 0;
      const predictor =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? up
              : filter === 3
                ? (left + up) >> 1
                : paeth(left, up, upLeft);
      current[i] = (line[i] + predictor) & 0xff;
    }
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (bitDepth < 8) {
        const bit = x * bitDepth;
        const value = (current[bit >> 3] >> (8 - bitDepth - (bit & 7))) & ((1 << bitDepth) - 1);
        grey[row + x] = Math.round((value * 255) / ((1 << bitDepth) - 1));
        continue;
      }
      const i = x * channels;
      let value =
        channels >= 3
          ? Math.round(0.299 * current[i] + 0.587 * current[i + 1] + 0.114 * current[i + 2])
          : current[i];
      // Transparent counts as paper, as on the A4 sheet in the browser.
      const alpha = channels === 2 ? current[i + 1] : channels === 4 ? current[i + 3] : 255;
      if (alpha < 128) value = 255;
      grey[row + x] = value;
    }
    [previous, current] = [current, previous];
  }
  return { width, height, grey };
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

/** An 8-bit greyscale PNG from rows of grey bytes. */
export function encodePng(image: GreyImage): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header[8] = 8;
  header[9] = 0;
  const raw = Buffer.alloc((image.width + 1) * image.height);
  for (let y = 0; y < image.height; y += 1) {
    raw[y * (image.width + 1)] = 0;
    raw.set(image.grey.subarray(y * image.width, (y + 1) * image.width), y * (image.width + 1) + 1);
  }
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
