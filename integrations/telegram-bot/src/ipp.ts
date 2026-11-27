import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/** A small IPP/2.0 client (RFC 8010/8011) for one network printer: Print-Job with a PWG Raster
 * document, Get-Job-Attributes to follow it, and Get-Printer-Attributes to check it is there.
 * Plain `ipp://` over HTTP on the home network; no authentication. */

export const Operation = {
  PrintJob: 0x0002,
  GetJobAttributes: 0x0009,
  GetPrinterAttributes: 0x000b,
} as const;

const Tag = {
  operation: 0x01,
  job: 0x02,
  end: 0x03,
  integer: 0x21,
  boolean: 0x22,
  enum: 0x23,
  text: 0x41,
  name: 0x42,
  keyword: 0x44,
  uri: 0x45,
  charset: 0x47,
  language: 0x48,
  mimeType: 0x49,
} as const;

/** job-state values (RFC 8011 §5.3.7). */
export const JobState = {
  pending: 3,
  held: 4,
  processing: 5,
  stopped: 6,
  canceled: 7,
  aborted: 8,
  completed: 9,
} as const;

export class IppError extends Error {
  /** IPP status code, or 0 when the printer could not be reached. */
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Value = string | number | boolean;
export type Attributes = Record<string, Value[]>;

interface Attribute {
  tag: number;
  name: string;
  values: Value[];
}

function encodeValue(tag: number, value: Value): Buffer {
  if (tag === Tag.integer || tag === Tag.enum) {
    const buffer = Buffer.alloc(4);
    buffer.writeInt32BE(Number(value), 0);
    return buffer;
  }
  if (tag === Tag.boolean) return Buffer.from([value ? 1 : 0]);
  return Buffer.from(String(value), "utf8");
}

export function encodeRequest(
  operation: number,
  requestId: number,
  groups: { tag: number; attributes: Attribute[] }[],
  document?: Buffer
): Buffer {
  const parts: Buffer[] = [];
  const head = Buffer.alloc(8);
  head.writeUInt16BE(0x0200, 0);
  head.writeUInt16BE(operation, 2);
  head.writeUInt32BE(requestId, 4);
  parts.push(head);
  for (const group of groups) {
    parts.push(Buffer.from([group.tag]));
    for (const attribute of group.attributes) {
      attribute.values.forEach((value, index) => {
        const name = Buffer.from(index === 0 ? attribute.name : "", "utf8");
        const data = encodeValue(attribute.tag, value);
        const meta = Buffer.alloc(3);
        meta[0] = attribute.tag;
        meta.writeUInt16BE(name.length, 1);
        const size = Buffer.alloc(2);
        size.writeUInt16BE(data.length, 0);
        parts.push(meta, name, size, data);
      });
    }
  }
  parts.push(Buffer.from([Tag.end]));
  if (document) parts.push(document);
  return Buffer.concat(parts);
}

export function decodeResponse(bytes: Buffer): { status: number; attributes: Attributes } {
  if (bytes.length < 9) throw new IppError(0, "short IPP response");
  const status = bytes.readUInt16BE(2);
  const attributes: Attributes = {};
  let offset = 8;
  let last = "";
  while (offset < bytes.length) {
    const tag = bytes[offset];
    offset += 1;
    if (tag === Tag.end) break;
    if (tag < 0x10) continue; // a group delimiter
    const nameLength = bytes.readUInt16BE(offset);
    const name = bytes.toString("utf8", offset + 2, offset + 2 + nameLength);
    offset += 2 + nameLength;
    const valueLength = bytes.readUInt16BE(offset);
    const raw = bytes.subarray(offset + 2, offset + 2 + valueLength);
    offset += 2 + valueLength;
    const value: Value =
      (tag === Tag.integer || tag === Tag.enum) && valueLength === 4
        ? raw.readInt32BE(0)
        : tag === Tag.boolean
          ? raw[0] === 1
          : raw.toString("utf8");
    const key = name || last;
    if (name) last = name;
    (attributes[key] ??= []).push(value);
  }
  return { status, attributes };
}

export interface PrintOptions {
  jobName: string;
  documentFormat: string;
  media: string;
  colorMode: "monochrome" | "color";
}

export interface IppPrinter {
  printJob(document: Buffer, options: PrintOptions): Promise<number>;
  jobState(jobId: number): Promise<{ state: number; reasons: string[] }>;
  printerState(): Promise<{ state: number; reasons: string[] }>;
}

/** `ipp://host:631/path` is sent as HTTP POST to `http://host:631/path`. */
export function httpUrl(printerUri: string): string {
  return printerUri.replace(/^ipp:/, "http:").replace(/^ipps:/, "https:");
}

/** Sends one IPP request body and resolves with the response body. */
export type IppTransport = (url: string, body: Buffer) => Promise<Buffer>;

/** HTTP POST through `node:http`, not fetch: printers such as the Canon TS6500i answer with an
 * unsolicited `100 Continue` first, which fetch (undici) rejects as a bad response. */
export function httpTransport(timeoutMs = 30_000): IppTransport {
  return (url, body) =>
    new Promise((resolve, reject) => {
      const target = new URL(url);
      const send = target.protocol === "https:" ? httpsRequest : httpRequest;
      const req = send(
        target,
        {
          method: "POST",
          headers: { "Content-Type": "application/ipp", "Content-Length": body.length },
          timeout: timeoutMs,
          // A home printer's certificate is self-signed; plain ipp:// is the usual setting.
          ...(target.protocol === "https:" ? { rejectUnauthorized: false } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            res.statusCode === 200
              ? resolve(Buffer.concat(chunks))
              : reject(new IppError(0, `printer HTTP ${res.statusCode}`))
          );
          res.on("error", reject);
        }
      );
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", (error) => reject(new IppError(0, `printer unreachable: ${error.message}`)));
      req.end(body);
    });
}

export function createIppPrinter(
  printerUri: string,
  transport: IppTransport = httpTransport()
): IppPrinter {
  let requestId = 0;
  const base: Attribute[] = [
    { tag: Tag.charset, name: "attributes-charset", values: ["utf-8"] },
    { tag: Tag.language, name: "attributes-natural-language", values: ["en"] },
    { tag: Tag.uri, name: "printer-uri", values: [printerUri] },
  ];

  async function send(
    operation: number,
    groups: { tag: number; attributes: Attribute[] }[],
    document?: Buffer
  ) {
    const body = encodeRequest(operation, ++requestId, groups, document);
    let raw: Buffer;
    try {
      raw = await transport(httpUrl(printerUri), body);
    } catch (error) {
      if (error instanceof IppError) throw error;
      throw new IppError(0, `printer unreachable: ${(error as Error).message}`);
    }
    const decoded = decodeResponse(raw);
    // 0x0000–0x00ff are the successful statuses.
    if (decoded.status > 0x00ff) {
      throw new IppError(
        decoded.status,
        `IPP status 0x${decoded.status.toString(16).padStart(4, "0")}`
      );
    }
    return decoded.attributes;
  }

  return {
    async printJob(document, options) {
      const attributes = await send(
        Operation.PrintJob,
        [
          {
            tag: Tag.operation,
            attributes: [
              ...base,
              { tag: Tag.name, name: "requesting-user-name", values: ["marplanner"] },
              { tag: Tag.name, name: "job-name", values: [options.jobName] },
              { tag: Tag.mimeType, name: "document-format", values: [options.documentFormat] },
            ],
          },
          {
            tag: Tag.job,
            attributes: [
              { tag: Tag.keyword, name: "media", values: [options.media] },
              { tag: Tag.keyword, name: "print-color-mode", values: [options.colorMode] },
              { tag: Tag.keyword, name: "sides", values: ["one-sided"] },
            ],
          },
        ],
        document
      );
      const jobId = attributes["job-id"]?.[0];
      if (typeof jobId !== "number") throw new IppError(0, "no job-id in the response");
      return jobId;
    },
    async jobState(jobId) {
      const attributes = await send(Operation.GetJobAttributes, [
        {
          tag: Tag.operation,
          attributes: [
            ...base,
            { tag: Tag.integer, name: "job-id", values: [jobId] },
            {
              tag: Tag.keyword,
              name: "requested-attributes",
              values: ["job-state", "job-state-reasons"],
            },
          ],
        },
      ]);
      return {
        state: Number(attributes["job-state"]?.[0] ?? 0),
        reasons: (attributes["job-state-reasons"] ?? []).map(String),
      };
    },
    async printerState() {
      const attributes = await send(Operation.GetPrinterAttributes, [
        {
          tag: Tag.operation,
          attributes: [
            ...base,
            {
              tag: Tag.keyword,
              name: "requested-attributes",
              values: ["printer-state", "printer-state-reasons"],
            },
          ],
        },
      ]);
      return {
        state: Number(attributes["printer-state"]?.[0] ?? 0),
        reasons: (attributes["printer-state-reasons"] ?? []).map(String),
      };
    },
  };
}
