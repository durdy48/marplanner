import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addDays,
  isCalendarDate,
  isClockTime,
  localTime,
  localToUtc,
  longDate,
  todayIn,
} from "../src/dates.ts";

describe("dates", () => {
  it("validates calendar dates and clock times strictly", () => {
    assert.equal(isCalendarDate("2026-02-28"), true);
    assert.equal(isCalendarDate("2026-02-29"), false);
    assert.equal(isCalendarDate("2026-2-1"), false);
    assert.equal(isClockTime("17:05"), true);
    assert.equal(isClockTime("24:00"), false);
    assert.equal(isClockTime("7:05"), false);
  });

  it("adds days across month and year ends", () => {
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  });

  it("takes today from the household timezone, not UTC", () => {
    // 23:30 UTC on 27 Nov is already 28 Nov in Madrid (UTC+1).
    const nowMs = Date.parse("2026-11-27T23:30:00Z");
    assert.equal(todayIn("Europe/Madrid", nowMs), "2026-11-28");
    assert.equal(todayIn("UTC", nowMs), "2026-11-27");
  });

  it("converts household wall-clock times to UTC on both sides of a DST change", () => {
    assert.equal(localToUtc("2026-11-28", "17:00", "Europe/Madrid"), "2026-11-28T16:00:00.000Z");
    assert.equal(localToUtc("2026-07-01", "17:00", "Europe/Madrid"), "2026-07-01T15:00:00.000Z");
    // The day the clocks go forward (29 March 2026) and back (25 October 2026).
    assert.equal(localToUtc("2026-03-29", "10:00", "Europe/Madrid"), "2026-03-29T08:00:00.000Z");
    assert.equal(localToUtc("2026-10-25", "10:00", "Europe/Madrid"), "2026-10-25T09:00:00.000Z");
    assert.equal(localTime("2026-11-28T16:00:00.000Z", "Europe/Madrid"), "17:00");
  });

  it("spells dates out in the household language", () => {
    assert.equal(longDate("2026-12-03", "es"), "jueves, 3 de diciembre");
    assert.equal(longDate("2026-12-03", "en"), "Thursday 3 December");
  });
});
