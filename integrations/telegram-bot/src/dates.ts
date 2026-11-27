/** Household-local calendar helpers. Dates are `YYYY-MM-DD`, times `HH:MM`, both in the
 * household timezone; never the container's. */

export type Language = "es" | "en";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isCalendarDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isClockTime(value: string): boolean {
  return TIME_RE.test(value);
}

export function todayIn(timezone: string, nowMs: number = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(nowMs));
}

export function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

/** Offset of `timezone` from UTC at `instantMs`, in milliseconds. */
function offsetMs(instantMs: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second")
  );
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** The UTC instant (ISO string) of a household-local wall-clock time. */
export function localToUtc(date: string, time: string, timezone: string): string {
  const [hour, minute] = time.split(":").map(Number);
  const wall = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    hour,
    minute
  );
  let instant = wall - offsetMs(wall, timezone);
  // A second pass settles instants near a DST change.
  instant = wall - offsetMs(instant, timezone);
  return new Date(instant).toISOString();
}

/** Household-local `HH:MM` of a UTC instant. */
export function localTime(instant: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(instant));
}

function locale(language: Language): string {
  return language === "es" ? "es-ES" : "en-GB";
}

/** "jueves, 3 de diciembre" / "Thursday 3 December". */
export function longDate(date: string, language: Language): string {
  return new Intl.DateTimeFormat(locale(language), {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

export function weekdayName(date: string, language: Language): string {
  return new Intl.DateTimeFormat(locale(language), { weekday: "long", timeZone: "UTC" }).format(
    new Date(`${date}T00:00:00Z`)
  );
}

export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
