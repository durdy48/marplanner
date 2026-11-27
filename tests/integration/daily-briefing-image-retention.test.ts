import { describe, expect, it } from "vitest";
import { getDb } from "../../src/server/db/client";
import {
  BRIEFING_IMAGE_RETENTION_DAYS,
  pruneOldBriefingImages,
  readBriefingPng,
} from "../../src/server/modules/daily-briefing/index";
import { useIsolatedDb } from "../helpers/db";
import { seedMember } from "../helpers/daily-briefing-seed";

/** Stored briefing images are dropped after the retention window; the text payload stays. */
describe("daily-briefing image retention", () => {
  useIsolatedDb();

  const TODAY = "2026-11-27";
  const PAYLOAD = '{"blocks":[]}';

  function seedRowWithImage(memberId: string, date: string): void {
    const now = Date.now();
    getDb()
      .prepare(
        `INSERT INTO daily_briefing
          (id, member_id, date, status, payload, failed_render_blocks, raster_bits, raster_height, png, created_at, updated_at)
         VALUES (?, ?, ?, 'ready', ?, '[]', ?, ?, ?, ?, ?)`
      )
      .run(
        `briefing-${memberId}-${date}`,
        memberId,
        date,
        PAYLOAD,
        Buffer.from([1, 2, 3]),
        3,
        Buffer.from([4, 5, 6]),
        now,
        now
      );
  }

  function readRow(memberId: string, date: string) {
    return getDb()
      .prepare(
        "SELECT status, payload, raster_bits, raster_height, png FROM daily_briefing WHERE member_id = ? AND date = ?"
      )
      .get(memberId, date) as {
      status: string;
      payload: string;
      raster_bits: Buffer | null;
      raster_height: number | null;
      png: Buffer | null;
    };
  }

  it("keeps the images of the last 14 days, today included, and drops older ones", () => {
    expect(BRIEFING_IMAGE_RETENTION_DAYS).toBe(14);
    seedMember("kid");
    seedRowWithImage("kid", TODAY);
    seedRowWithImage("kid", "2026-11-14"); // oldest day inside the window
    seedRowWithImage("kid", "2026-11-13"); // first day outside it
    seedRowWithImage("kid", "2026-10-01");

    expect(pruneOldBriefingImages(TODAY)).toBe(2);

    expect(readRow("kid", TODAY).png).not.toBeNull();
    expect(readRow("kid", "2026-11-14").raster_bits).not.toBeNull();
    for (const date of ["2026-11-13", "2026-10-01"]) {
      const row = readRow("kid", date);
      expect(row.raster_bits).toBeNull();
      expect(row.raster_height).toBeNull();
      expect(row.png).toBeNull();
      expect(row.payload).toBe(PAYLOAD);
      expect(row.status).toBe("ready");
    }
  });

  it("leaves a pruned briefing readable as one without a printable image", () => {
    seedMember("kid");
    seedRowWithImage("kid", "2026-10-01");
    pruneOldBriefingImages(TODAY);

    expect(readBriefingPng("kid", "2026-10-01")).toMatchObject({ found: true, png: null });
  });

  it("counts only rows that still had an image, so a second pass changes nothing", () => {
    seedMember("kid");
    seedRowWithImage("kid", "2026-10-01");

    expect(pruneOldBriefingImages(TODAY)).toBe(1);
    expect(pruneOldBriefingImages(TODAY)).toBe(0);
  });

  it("crosses month and year boundaries when computing the cutoff", () => {
    seedMember("kid");
    seedRowWithImage("kid", "2025-12-21"); // 14th day back from 2026-01-03
    seedRowWithImage("kid", "2025-12-20");

    expect(pruneOldBriefingImages("2026-01-03")).toBe(1);
    expect(readRow("kid", "2025-12-21").png).not.toBeNull();
    expect(readRow("kid", "2025-12-20").png).toBeNull();
  });
});
