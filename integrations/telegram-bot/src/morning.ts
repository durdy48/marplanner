/** The morning summary (User Story 6): once a day, at the configured household time, every
 * listed parent gets the day's agenda, menu and notes with a button to the briefings. */

import { localTime, todayIn } from "./dates.ts";

/** A summary missed by more than this (the Mac was asleep, the bot was down) is skipped. */
export const MORNING_GRACE_MINUTES = 3 * 60;

function minutes(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

/** The household date the summary is due for at `nowMs`, or null. */
export function morningDue(
  nowMs: number,
  timezone: string,
  time: string,
  lastSent: string | null
): string | null {
  const today = todayIn(timezone, nowMs);
  if (lastSent === today) return null;
  const now = minutes(localTime(new Date(nowMs).toISOString(), timezone));
  const start = minutes(time);
  return now >= start && now < start + MORNING_GRACE_MINUTES ? today : null;
}
