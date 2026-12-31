import { describe, expect, test } from "vitest";

import {
  awardPoints,
  isCampaignEnded,
  validateCampaignExtension,
  isStaleReplay,
  isValidTimezone,
  nextScheduleHistory,
  normalizeTags,
  parseQueuedAt,
  scheduleEffectiveFrom,
  schedulesEqual,
  storedTargetCountForSchedule,
  totalStoredXp,
  validateDayKey,
  validateEffort,
  validateId,
  validateMetric,
  validateSchedule,
  validateTimezone,
  validateTitle,
  validateWeekStart,
} from "@/lib/action-validation";
import { addDaysToDayKey } from "@/lib/local-time";

describe("tag and title validation", () => {
  test("normalizeTags folds case, trims, drops empties and duplicates", () => {
    expect(normalizeTags([" Fitness ", "fitness", "", "  ", "RUN"])).toEqual([
      "fitness",
      "run",
    ]);
  });

  test("normalizeTags rejects non-array and non-string entries", () => {
    expect(() => normalizeTags("fitness" as unknown)).toThrow();
    expect(() => normalizeTags([1] as unknown)).toThrow();
  });

  test("titles are trimmed and blanks rejected", () => {
    expect(validateTitle("  Morning run ")).toBe("Morning run");
    expect(() => validateTitle("   ")).toThrow(/title/i);
    expect(() => validateTitle(42)).toThrow();
  });

  test("validateId trims non-empty strings and rejects blank or non-string ids", () => {
    expect(validateId("  camp-123  ")).toBe("camp-123");
    expect(validateId("camp-123")).toBe("camp-123");

    for (const bad of ["", "   ", 123, { id: "camp-123" }, undefined]) {
      expect(() => validateId(bad)).toThrow("ID must be a non-empty string");
      expect(() => validateId(bad, "Campaign id")).toThrow(
        "Campaign id must be a non-empty string",
      );
    }
  });
});

describe("profile field validation", () => {
  test("accepts real IANA zones, rejects invented ones", () => {
    expect(isValidTimezone("America/New_York")).toBe(true);
    expect(isValidTimezone("UTC")).toBe(true);
    expect(isValidTimezone("Mars/Olympus_Mons")).toBe(false);
    expect(validateTimezone(" Asia/Singapore ")).toBe("Asia/Singapore");
    expect(() => validateTimezone("not-a-zone")).toThrow(/timezone/i);
  });

  test("weekStart is exactly 0 or 1", () => {
    expect(validateWeekStart(0)).toBe(0);
    expect(validateWeekStart(1)).toBe(1);
    expect(() => validateWeekStart(2)).toThrow();
    expect(() => validateWeekStart("1")).toThrow();
  });

  test("effort is the engine enum", () => {
    expect(validateEffort("major")).toBe("major");
    expect(() => validateEffort("hard")).toThrow(/effort/i);
  });
});

describe("day keys", () => {
  test("accepts real calendar days, rejects impossible or misshaped ones", () => {
    expect(validateDayKey("2026-09-24")).toBe("2026-09-24");
    expect(() => validateDayKey("2026-02-30")).toThrow(/date/i);
    expect(() => validateDayKey("2026-9-4")).toThrow(/date/i);
    expect(() => validateDayKey("2026-13-01")).toThrow(/date/i);
  });

  test("addDaysToDayKey crosses month and year boundaries", () => {
    expect(addDaysToDayKey("2026-09-30", 1)).toBe("2026-10-01");
    expect(addDaysToDayKey("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDaysToDayKey("2026-09-24", -2)).toBe("2026-09-22");
  });
});

describe("schedule validation", () => {
  test("weekdays are deduplicated, sorted and range-checked", () => {
    expect(validateSchedule({ kind: "weekdays", days: [3, 1, 1, 5] })).toEqual({
      kind: "weekdays",
      days: [1, 3, 5],
    });
    expect(() => validateSchedule({ kind: "weekdays", days: [] })).toThrow();
    expect(() => validateSchedule({ kind: "weekdays", days: [7] })).toThrow();
  });

  test("quota counts are bounded integers", () => {
    expect(validateSchedule({ kind: "times-per-day", count: 3 })).toEqual({
      kind: "times-per-day",
      count: 3,
    });
    expect(() =>
      validateSchedule({ kind: "times-per-day", count: 0 }),
    ).toThrow();
    // Bounds match habit-editor.tsx inputs: per-day 1..24, per-week 1..7.
    expect(validateSchedule({ kind: "times-per-day", count: 24 })).toEqual({
      kind: "times-per-day",
      count: 24,
    });
    expect(() =>
      validateSchedule({ kind: "times-per-day", count: 25 }),
    ).toThrow();
    expect(() =>
      validateSchedule({ kind: "times-per-week", count: 8 }),
    ).toThrow();
    expect(() =>
      validateSchedule({ kind: "times-per-week", count: 1.5 }),
    ).toThrow();
    expect(() => validateSchedule({ kind: "monthly" })).toThrow(/schedule/i);
    expect(() => validateSchedule(null)).toThrow(/schedule/i);
  });

  test("schedulesEqual compares by value, not key order", () => {
    expect(
      schedulesEqual({ kind: "weekdays", days: [1, 3] }, {
        days: [1, 3],
        kind: "weekdays",
      } as never),
    ).toBe(true);
    expect(
      schedulesEqual({ kind: "daily" }, { kind: "times-per-week", count: 3 }),
    ).toBe(false);
  });
});

describe("goal metric validation (pace requires target > 0)", () => {
  test("valid metric is trimmed; target/current/unit are checked", () => {
    expect(validateMetric({ target: 12, current: 3, unit: " books " })).toEqual(
      { target: 12, current: 3, unit: "books" },
    );
    expect(() => validateMetric({ target: 0, current: 0, unit: "x" })).toThrow(
      /target/i,
    );
    expect(() =>
      validateMetric({ target: 5, current: -1, unit: "x" }),
    ).toThrow();
    expect(() =>
      validateMetric({ target: 5, current: 0, unit: " " }),
    ).toThrow();
    expect(() =>
      validateMetric({ target: Number.NaN, current: 0, unit: "x" }),
    ).toThrow();
  });
});

describe("queued replay timestamps", () => {
  const now = new Date("2026-09-24T15:00:00.000Z");

  test("undefined/null queue means a live action", () => {
    expect(parseQueuedAt(undefined, now)).toBeNull();
    expect(parseQueuedAt(null, now)).toBeNull();
  });

  test("valid ISO parses; garbage is rejected, not silently applied", () => {
    expect(parseQueuedAt("2026-09-24T10:00:00.000Z", now)?.toISOString()).toBe(
      "2026-09-24T10:00:00.000Z",
    );
    expect(() => parseQueuedAt("yesterday-ish", now)).toThrow(/queued/i);
  });

  test("future queued timestamps clamp to now so a skewed clock cannot poison the guard", () => {
    expect(parseQueuedAt("2999-01-01T00:00:00.000Z", now)).toEqual(now);
  });

  test("a replay older than the row's last update is stale; equal is not", () => {
    const queued = new Date("2026-09-24T10:00:00.000Z");
    expect(isStaleReplay(new Date("2026-09-24T11:00:00.000Z"), queued)).toBe(
      true,
    );
    expect(isStaleReplay(queued, queued)).toBe(false);
    expect(isStaleReplay(new Date("2026-09-24T09:00:00.000Z"), queued)).toBe(
      false,
    );
    expect(isStaleReplay(new Date("2026-09-24T11:00:00.000Z"), null)).toBe(
      false,
    );
    expect(isStaleReplay(null, queued)).toBe(false);
  });
});

describe("schedule history", () => {
  const history = [
    { from: "2026-09-01", schedule: { kind: "daily" } as const },
    {
      from: "2026-09-20",
      schedule: { kind: "times-per-week", count: 3 } as const,
    },
  ];

  test("effective day is today when unrecorded, tomorrow when today is recorded", () => {
    expect(scheduleEffectiveFrom("2026-09-24", false)).toBe("2026-09-24");
    expect(scheduleEffectiveFrom("2026-09-24", true)).toBe("2026-09-25");
    expect(scheduleEffectiveFrom("2026-09-30", true)).toBe("2026-10-01");
  });

  test("next history seeds a legacy habit from createdAt and replaces same-day entries", () => {
    const seeded = nextScheduleHistory({
      schedule: { kind: "daily" },
      createdAt: "2026-09-01",
      newSchedule: { kind: "weekdays", days: [1, 3, 5] },
      effectiveFrom: "2026-09-24",
    });
    expect(seeded).toEqual([
      { from: "2026-09-01", schedule: { kind: "daily" } },
      { from: "2026-09-24", schedule: { kind: "weekdays", days: [1, 3, 5] } },
    ]);

    const replaced = nextScheduleHistory({
      schedule: { kind: "daily" },
      scheduleHistory: history,
      createdAt: "2026-09-01",
      newSchedule: { kind: "daily" },
      effectiveFrom: "2026-09-20",
    });
    expect(replaced).toHaveLength(2);
    expect(replaced[1]).toEqual({
      from: "2026-09-20",
      schedule: { kind: "daily" },
    });
  });
});

describe("stored daily targets", () => {
  test("matches the engine/board per-period target, weekly count included", () => {
    expect(
      storedTargetCountForSchedule({ kind: "times-per-day", count: 3 }),
    ).toBe(3);
    // The board's stepper targets the week count on a daily entry; the
    // engine aggregates daily metCounts into the profile week.
    expect(
      storedTargetCountForSchedule({ kind: "times-per-week", count: 3 }),
    ).toBe(3);
    expect(storedTargetCountForSchedule({ kind: "daily" })).toBe(1);
    expect(storedTargetCountForSchedule({ kind: "weekdays", days: [1] })).toBe(
      1,
    );
  });
});

describe("campaign ended state", () => {
  const today = "2026-09-24";
  test("endAt is the first excluded date: today >= endAt means ended", () => {
    expect(
      isCampaignEnded({ status: "active", endAt: "2026-09-30" }, today),
    ).toBe(false);
    expect(
      isCampaignEnded({ status: "active", endAt: "2026-09-25" }, today),
    ).toBe(false);
    // On endAt itself the campaign has ended (start + 30/60/90 excluded).
    expect(
      isCampaignEnded({ status: "active", endAt: "2026-09-24" }, today),
    ).toBe(true);
    expect(
      isCampaignEnded({ status: "active", endAt: "2026-09-23" }, today),
    ).toBe(true);
    expect(
      isCampaignEnded({ status: "ended", endAt: "2026-12-31" }, today),
    ).toBe(true);
    expect(
      isCampaignEnded({ status: "archived", endAt: "2026-12-31" }, today),
    ).toBe(true);
  });

  test("extension must move past both the current end and today", () => {
    const base = { currentEndAt: "2026-10-31", todayKey: today };
    expect(validateCampaignExtension({ ...base, newEndAt: "2026-11-30" })).toBe(
      "2026-11-30",
    );
    expect(() =>
      validateCampaignExtension({ ...base, newEndAt: "2026-10-31" }),
    ).toThrow(/current end/i);
    expect(() =>
      validateCampaignExtension({ ...base, newEndAt: "2026-09-24" }),
    ).toThrow(/current end/i);
    // Past the old end but not past today still cannot resurrect it.
    expect(() =>
      validateCampaignExtension({
        currentEndAt: "2026-09-01",
        todayKey: today,
        newEndAt: "2026-09-24",
      }),
    ).toThrow(/after today/i);
  });
});

describe("permanent XP awards", () => {
  test("first actual completion stores effort points", () => {
    expect(
      awardPoints({ xpAwarded: false, xpPoints: 0 }, "small", true),
    ).toEqual({
      xpAwarded: true,
      xpPoints: 5,
    });
    expect(
      awardPoints({ xpAwarded: false, xpPoints: 0 }, "small", false),
    ).toEqual({
      xpAwarded: false,
      xpPoints: 0,
    });
  });

  test("stored points survive a later effort edit — they are never recomputed", () => {
    // Awarded 5 as "small"; habit effort later edited to "major".
    expect(
      awardPoints({ xpAwarded: true, xpPoints: 5 }, "major", true),
    ).toEqual({
      xpAwarded: true,
      xpPoints: 5,
    });
    // Even a correction back to zero or a rest keeps the stored points.
    expect(
      awardPoints({ xpAwarded: true, xpPoints: 5 }, "major", false),
    ).toEqual({
      xpAwarded: true,
      xpPoints: 5,
    });
  });

  test("legacy awarded rows with no stored points backfill once from current effort", () => {
    expect(
      awardPoints({ xpAwarded: true, xpPoints: 0 }, "medium", false),
    ).toEqual({
      xpAwarded: true,
      xpPoints: 10,
    });
  });

  test("totalStoredXp sums stored points; effort edits and rest/reopen cannot shrink it", () => {
    const xp = totalStoredXp({
      habits: [{ id: "h1", effort: "major" }],
      occurrences: [
        // Awarded 5 when small; now corrected to a miss. Still counts (permanent).
        { habitId: "h1", xpAwarded: true, xpPoints: 5 },
        { habitId: "h1", xpAwarded: false, xpPoints: 0 },
      ],
      tasks: [
        // Reopened after awarding 10 as medium; effort unchanged.
        { effort: "medium", xpAwarded: true, xpPoints: 10 },
        // Legacy flagged row without stored points falls back to effort value.
        { effort: "small", xpAwarded: true, xpPoints: 0 },
      ],
    });
    expect(xp).toBe(20);
  });
});
