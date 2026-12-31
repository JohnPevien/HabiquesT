// Local-day helpers shared by server actions, the engine, and UI. All keys
// are YYYY-MM-DD calendar days in a fixed IANA zone.
//
// DST safety: day arithmetic never adds 24h blocks to an instant (a local
// day can be 23h or 25h long, so instant arithmetic can skip or repeat a
// day). Instants are first reduced to their calendar day key in the zone,
// and all stepping happens on the YYYY-MM-DD components via UTC-anchored
// calendar math, which has no DST.

/** Today plus the previous two closed local days are editable. */
export const CORRECTION_WINDOW_DAYS = 2;

const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True when the value is a YYYY-MM-DD local day key (no time component). */
export function isDayKey(value: string): boolean {
  return DAY_KEY_PATTERN.test(value);
}

function dayKeyUtcMs(dayKey: string): number {
  if (!isDayKey(dayKey)) {
    throw new Error(`Invalid day key "${dayKey}" (expected YYYY-MM-DD)`);
  }
  const [year, month, day] = dayKey.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

function utcMsToDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Local day key for an instant, in the given IANA zone (default UTC). */
export function localDayKey(date: Date, timezone = "UTC"): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    calendar: "iso8601",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const byType = new Map(parts.map((p) => [p.type, p.value]));
  return `${byType.get("year")}-${byType.get("month")}-${byType.get("day")}`;
}

/**
 * Calendar day key for a stored date value: a date-only value is already a
 * local day key and is returned unchanged (parsing it as an instant would
 * shift it in western zones); an ISO instant resolves in the zone.
 */
export function dayKeyFromDateValue(value: string, timezone = "UTC"): string {
  if (isDayKey(value)) return value;
  return localDayKey(new Date(value), timezone);
}

/** The day key `days` calendar days away from the given day key. */
export function addDaysToDayKey(dayKey: string, days: number): string {
  return utcMsToDayKey(dayKeyUtcMs(dayKey) + days * 86_400_000);
}

/** Whole calendar days from one day key to another (negative if reversed). */
export function dayDiff(fromDayKey: string, toDayKey: string): number {
  return Math.round(
    (dayKeyUtcMs(toDayKey) - dayKeyUtcMs(fromDayKey)) / 86_400_000,
  );
}

/** Weekday of a day key: 0 = Sunday … 6 = Saturday. */
export function weekdayOfDayKey(dayKey: string): number {
  return new Date(dayKeyUtcMs(dayKey)).getUTCDay();
}

/** First day of the profile week containing `dayKey` (weekStart 0=Sun, 1=Mon). */
export function weekStartDayKey(dayKey: string, weekStart: 0 | 1 = 1): string {
  const offset = (weekdayOfDayKey(dayKey) - weekStart + 7) % 7;
  return addDaysToDayKey(dayKey, -offset);
}

/**
 * Day key N calendar days away from an instant, in the zone. The instant is
 * reduced to its local day key first, so DST transitions cannot pull the
 * result across an unintended boundary. Signature kept for existing callers.
 */
export function addLocalDays(
  date: Date,
  days: number,
  timezone = "UTC",
): string {
  return addDaysToDayKey(localDayKey(date, timezone), days);
}

/** Editable day keys: today + the previous CORRECTION_WINDOW_DAYS closed days. */
export function correctionWindowDates(now: Date, timezone = "UTC"): string[] {
  const today = localDayKey(now, timezone);
  const dates = [today];
  for (let i = 1; i <= CORRECTION_WINDOW_DAYS; i++) {
    dates.push(addDaysToDayKey(today, -i));
  }
  return dates; // [today, yesterday, day-before] — caller may sort()
}
