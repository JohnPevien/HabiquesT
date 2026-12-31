import { describe, expect, test } from "vitest";

import {
  addDaysToDayKey,
  addLocalDays,
  correctionWindowDates,
  dayDiff,
  dayKeyFromDateValue,
  localDayKey,
  weekdayOfDayKey,
  weekStartDayKey,
} from "@/lib/local-time";

const NY = "America/New_York";

describe("localDayKey", () => {
  test("resolves the calendar day in the profile zone, not UTC", () => {
    // 03:30 UTC is still the previous evening in New York (EDT, UTC-4).
    expect(localDayKey(new Date("2026-09-24T03:30:00Z"), NY)).toBe(
      "2026-09-23",
    );
    expect(localDayKey(new Date("2026-09-24T04:30:00Z"), NY)).toBe(
      "2026-09-24",
    );
  });
});

describe("dayKeyFromDateValue", () => {
  test("a date-only value is already a local day key in every zone", () => {
    // new Date("2026-03-01") is UTC midnight; reading it back through a
    // western zone would wrongly shift it to Feb 28.
    expect(dayKeyFromDateValue("2026-03-01", NY)).toBe("2026-03-01");
    expect(dayKeyFromDateValue("2026-03-01", "Asia/Singapore")).toBe(
      "2026-03-01",
    );
  });

  test("an ISO instant resolves to its calendar day in the zone", () => {
    expect(dayKeyFromDateValue("2026-03-09T04:30:00Z", NY)).toBe("2026-03-09");
    expect(dayKeyFromDateValue("2026-03-09T04:30:00Z", "UTC")).toBe(
      "2026-03-09",
    );
  });
});

describe("DST-safe day arithmetic", () => {
  test("spring forward: stepping back from the day after the jump lands on the 23-hour day", () => {
    // DST begins Sun 2026-03-08 in America/New_York; Mar 8 has 23 hours.
    // 04:30 UTC on Mar 9 is 00:30 EDT on Mar 9. Subtracting a flat 24h
    // would land on Mar 7 23:30 EST and skip Mar 8 entirely.
    const now = new Date("2026-03-09T04:30:00Z");
    expect(localDayKey(now, NY)).toBe("2026-03-09");
    expect(addLocalDays(now, -1, NY)).toBe("2026-03-08");
    expect(addLocalDays(now, -2, NY)).toBe("2026-03-07");
    expect(correctionWindowDates(now, NY)).toEqual([
      "2026-03-09",
      "2026-03-08",
      "2026-03-07",
    ]);
  });

  test("fall back: stepping back across the repeated hour stays on consecutive days", () => {
    // DST ends Sun 2026-11-01; Nov 1 has 25 hours. 05:30 UTC on Nov 2 is
    // 00:30 EST on Nov 2.
    const now = new Date("2026-11-02T05:30:00Z");
    expect(localDayKey(now, NY)).toBe("2026-11-02");
    expect(addLocalDays(now, -1, NY)).toBe("2026-11-01");
    expect(addLocalDays(now, -2, NY)).toBe("2026-10-31");
  });

  test("seven steps back from just after spring-forward midnight are seven distinct consecutive days", () => {
    const now = new Date("2026-03-09T04:30:00Z");
    const keys = Array.from({ length: 7 }, (_, i) => addLocalDays(now, -i, NY));
    expect(keys).toEqual([
      "2026-03-09",
      "2026-03-08",
      "2026-03-07",
      "2026-03-06",
      "2026-03-05",
      "2026-03-04",
      "2026-03-03",
    ]);
    expect(new Set(keys).size).toBe(7);
  });

  test("calendar arithmetic crosses month, year and leap boundaries", () => {
    expect(addLocalDays(new Date("2026-01-01T12:00:00Z"), -1, "UTC")).toBe(
      "2025-12-31",
    );
    expect(addDaysToDayKey("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysToDayKey("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDaysToDayKey("2026-03-07", 2)).toBe("2026-03-09");
    expect(addDaysToDayKey("2026-09-24", -6)).toBe("2026-09-18");
  });

  test("dayDiff counts calendar days between keys, across DST weekends", () => {
    expect(dayDiff("2026-03-07", "2026-03-09")).toBe(2);
    expect(dayDiff("2026-03-09", "2026-03-07")).toBe(-2);
    expect(dayDiff("2026-09-18", "2026-09-24")).toBe(6);
    expect(dayDiff("2026-09-24", "2026-09-24")).toBe(0);
  });
});

describe("weekdayOfDayKey / weekStartDayKey", () => {
  test("weekday is derived from the calendar key (0 = Sunday)", () => {
    expect(weekdayOfDayKey("2026-09-20")).toBe(0); // Sunday
    expect(weekdayOfDayKey("2026-09-21")).toBe(1); // Monday
    expect(weekdayOfDayKey("2026-09-24")).toBe(4); // Thursday
  });

  test("week start honors the profile weekStart (0 = Sunday, 1 = Monday)", () => {
    expect(weekStartDayKey("2026-09-24", 1)).toBe("2026-09-21");
    expect(weekStartDayKey("2026-09-24", 0)).toBe("2026-09-20");
    expect(weekStartDayKey("2026-09-20", 0)).toBe("2026-09-20");
    expect(weekStartDayKey("2026-09-20", 1)).toBe("2026-09-14");
    expect(weekStartDayKey("2026-09-21", 1)).toBe("2026-09-21");
    expect(weekStartDayKey("2026-09-21", 0)).toBe("2026-09-20");
  });
});
