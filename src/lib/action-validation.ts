// Server-side input validation and mutation policy for Server Actions.
// Actions receive untrusted client payloads, so every field is checked here
// before it touches the database. Pure functions only — no DB, no session.
// Schedule resolution for a given day (scheduleForDay / isScheduledOn) is
// owned by the engine; this module owns validation, history edits, the
// offline-replay guard, and permanent-XP bookkeeping.

import {
  effortXp,
  normalizeTag,
  targetCountForSchedule,
  type Effort,
  type Schedule,
  type ScheduleHistoryEntry,
  type Weekday,
} from "@/lib/engine";
import { addDaysToDayKey, isDayKey } from "@/lib/local-time";

export type { ScheduleHistoryEntry };

// ---------------------------------------------------------------------------
// Strings, tags, titles
// ---------------------------------------------------------------------------

/** Normalize + dedupe a tag list (order-preserving). Throws on non-strings. */
export function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new Error("Tags must be a list of strings");
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") {
      throw new Error("Tags must be a list of strings");
    }
    const tag = normalizeTag(entry);
    if (tag !== null && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

/** Trimmed, non-empty id string. */
export function validateId(raw: unknown, label = "ID"): string {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return raw.trim();
}

/** Trimmed, non-empty title (or display name) within a sane length cap. */
export function validateTitle(raw: unknown, label = "Title"): string {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error(`${label} is required`);
  }
  const title = raw.trim();
  if (title.length > 200) {
    throw new Error(`${label} must be 200 characters or fewer`);
  }
  return title;
}

export function validateDisplayName(raw: unknown): string {
  const name = validateTitle(raw, "Display name");
  if (name.length > 80) {
    throw new Error("Display name must be 80 characters or fewer");
  }
  return name;
}

// ---------------------------------------------------------------------------
// Profile fields
// ---------------------------------------------------------------------------

export function isValidTimezone(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.trim().length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: raw.trim() });
    return true;
  } catch {
    return false;
  }
}

export function validateTimezone(raw: unknown): string {
  if (!isValidTimezone(raw)) {
    throw new Error(
      "Invalid timezone — pick an IANA zone such as America/New_York",
    );
  }
  return raw.trim();
}

export function validateWeekStart(raw: unknown): 0 | 1 {
  if (raw === 0 || raw === 1) return raw;
  throw new Error("Week start must be 0 (Sunday) or 1 (Monday)");
}

export function validateMode(raw: unknown): "rpg" | "anime" | "arcade" {
  if (raw === "rpg" || raw === "anime" || raw === "arcade") return raw;
  throw new Error("Mode must be rpg, anime or arcade");
}

export function validateTheme(raw: unknown): "system" | "light" | "dark" {
  if (raw === "system" || raw === "light" || raw === "dark") return raw;
  throw new Error("Theme must be system, light or dark");
}

export function validateEffort(raw: unknown): Effort {
  if (raw === "small" || raw === "medium" || raw === "major") return raw;
  throw new Error("Effort must be small, medium or major");
}

// ---------------------------------------------------------------------------
// Day keys and metrics
// ---------------------------------------------------------------------------

/** A real YYYY-MM-DD calendar day (shape alone would pass 2026-02-30). */
export function validateDayKey(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new Error("Date must be a YYYY-MM-DD day key");
  }
  const value = raw.trim();
  if (!isDayKey(value) || addDaysToDayKey(value, 0) !== value) {
    throw new Error(`Invalid date "${value}" — expected a real YYYY-MM-DD day`);
  }
  return value;
}

export interface GoalMetricInput {
  target: number;
  current: number;
  unit: string;
}

/** Pace needs target > 0 (backlog #4); current defaults to 0 when omitted. */
export function validateMetric(raw: unknown): GoalMetricInput {
  if (raw === null || typeof raw !== "object") {
    throw new Error("Metric must be an object with target, current and unit");
  }
  const metric = raw as { target?: unknown; current?: unknown; unit?: unknown };
  if (
    typeof metric.target !== "number" ||
    !Number.isFinite(metric.target) ||
    metric.target <= 0
  ) {
    throw new Error("Metric target must be greater than 0");
  }
  const current = metric.current ?? 0;
  if (typeof current !== "number" || !Number.isFinite(current) || current < 0) {
    throw new Error("Metric current must be 0 or more");
  }
  if (typeof metric.unit !== "string" || metric.unit.trim().length === 0) {
    throw new Error("Metric unit is required");
  }
  const unit = metric.unit.trim();
  if (unit.length > 30) {
    throw new Error("Metric unit must be 30 characters or fewer");
  }
  return { target: metric.target, current, unit };
}

// ---------------------------------------------------------------------------
// Schedules
// ---------------------------------------------------------------------------

function validateWeekday(raw: unknown): Weekday {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > 6) {
    throw new Error("Weekday must be an integer between 0 (Sunday) and 6");
  }
  return raw as Weekday;
}

function validateCount(
  raw: unknown,
  min: number,
  max: number,
  label: string,
): number {
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < min ||
    raw > max
  ) {
    throw new Error(
      `${label} count must be an integer between ${min} and ${max}`,
    );
  }
  return raw;
}

/** Runtime-validate an untrusted schedule payload into a canonical Schedule. */
export function validateSchedule(raw: unknown): Schedule {
  if (raw === null || typeof raw !== "object") {
    throw new Error("Schedule is required");
  }
  const input = raw as { kind?: unknown; days?: unknown; count?: unknown };
  switch (input.kind) {
    case "daily":
      return { kind: "daily" };
    case "weekdays": {
      if (!Array.isArray(input.days) || input.days.length === 0) {
        throw new Error("Weekdays schedule needs at least one weekday");
      }
      const days = [...new Set(input.days.map(validateWeekday))].sort(
        (a, b) => a - b,
      );
      return { kind: "weekdays", days };
    }
    case "times-per-day":
      return {
        kind: "times-per-day",
        count: validateCount(input.count, 1, 24, "Times-per-day"),
      };
    case "times-per-week":
      return {
        kind: "times-per-week",
        count: validateCount(input.count, 1, 7, "Times-per-week"),
      };
    default:
      throw new Error(`Unknown schedule kind: ${String(input.kind)}`);
  }
}

export function schedulesEqual(a: Schedule, b: Schedule): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "weekdays" && b.kind === "weekdays") {
    return (
      a.days.length === b.days.length &&
      a.days.every((day, i) => day === b.days[i])
    );
  }
  if (a.kind === "times-per-day" && b.kind === "times-per-day") {
    return a.count === b.count;
  }
  if (a.kind === "times-per-week" && b.kind === "times-per-week") {
    return a.count === b.count;
  }
  return true; // both daily
}

/**
 * Target stored on a single daily occurrence row — the engine's per-period
 * target, so the board's stepper (which reads the stored target, falling
 * back to targetCountForSchedule) matches what the server accepts. Weekly
 * quotas store the week count on each daily entry; the engine aggregates
 * the daily metCounts into profile weeks and owns that roll-up.
 */
export function storedTargetCountForSchedule(schedule: Schedule): number {
  return targetCountForSchedule(schedule);
}

/**
 * Day a schedule edit takes effect: today when nothing is recorded today,
 * tomorrow when today already has a row — yesterday/today keep their credit
 * under the schedule that governed them (backlog #8).
 */
export function scheduleEffectiveFrom(
  todayKey: string,
  recordedToday: boolean,
): string {
  return recordedToday ? addDaysToDayKey(todayKey, 1) : todayKey;
}

/**
 * Append a schedule era, replacing any entry for the same effective day
 * (re-editing before the era starts means the latest edit wins). Legacy
 * habits without history are seeded from creation with their current
 * schedule — the only record the old model kept.
 */
export function nextScheduleHistory(input: {
  schedule: Schedule;
  scheduleHistory?: ScheduleHistoryEntry[] | null;
  createdAt: string;
  newSchedule: Schedule;
  effectiveFrom: string;
}): ScheduleHistoryEntry[] {
  const base: ScheduleHistoryEntry[] =
    input.scheduleHistory && input.scheduleHistory.length > 0
      ? input.scheduleHistory.map((e) => ({
          from: e.from,
          schedule: e.schedule,
        }))
      : [{ from: input.createdAt, schedule: input.schedule }];
  const entries = base.filter((e) => e.from !== input.effectiveFrom);
  entries.push({ from: input.effectiveFrom, schedule: input.newSchedule });
  entries.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  return entries;
}

// ---------------------------------------------------------------------------
// Campaigns, offline replay, permanent XP
// ---------------------------------------------------------------------------

/**
 * Ended for membership purposes: not active, or today has reached endAt.
 * endAt is the first excluded date (start + 30/60/90 days), so the campaign
 * is already ended on endAt itself.
 */
export function isCampaignEnded(
  campaign: { status: string; endAt: string },
  todayKey: string,
): boolean {
  return campaign.status !== "active" || todayKey >= campaign.endAt;
}

/**
 * An extension must move the end past BOTH the current end and today:
 * landing on either boundary would leave the campaign ended on arrival.
 */
export function validateCampaignExtension(input: {
  currentEndAt: string;
  todayKey: string;
  newEndAt: unknown;
}): string {
  const newEndAt = validateDayKey(input.newEndAt);
  if (newEndAt <= input.currentEndAt) {
    throw new Error(
      "New end date must be after the campaign's current end date",
    );
  }
  if (newEndAt <= input.todayKey) {
    throw new Error("New end date must be after today");
  }
  return newEndAt;
}

/**
 * Parse an offline queuedAt timestamp. Garbage rejects loudly (the queue
 * surfaces it); a future timestamp (clock skew) clamps to now so one skewed
 * device clock cannot poison the latest-wins guard forever.
 */
export function parseQueuedAt(
  raw: string | null | undefined,
  now: Date = new Date(),
): Date | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new Error("Invalid queuedAt timestamp");
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    throw new Error("Invalid queuedAt timestamp");
  }
  const queued = new Date(ms);
  return queued.getTime() > now.getTime() ? new Date(now) : queued;
}

/** True when the row changed after this queued action was taken — replay loses. */
export function isStaleReplay(
  rowUpdatedAt: Date | string | null | undefined,
  queuedAt: Date | null,
): boolean {
  if (!queuedAt || !rowUpdatedAt) return false;
  const updated =
    rowUpdatedAt instanceof Date
      ? rowUpdatedAt.getTime()
      : Date.parse(rowUpdatedAt);
  return !Number.isNaN(updated) && updated > queuedAt.getTime();
}

/**
 * XP bookkeeping for one completion: points are stored on the row at award
 * time and never recomputed, so effort edits, corrections to missed/rest,
 * and task reopen/re-complete cycles cannot shrink or double-pay XP (ADR).
 * Legacy rows flagged awarded with 0 stored points backfill once.
 */
export function awardPoints(
  existing: { xpAwarded: boolean; xpPoints: number },
  effort: Effort,
  isActualCompletion: boolean,
): { xpAwarded: boolean; xpPoints: number } {
  if (existing.xpAwarded) {
    return {
      xpAwarded: true,
      xpPoints: existing.xpPoints > 0 ? existing.xpPoints : effortXp(effort),
    };
  }
  if (isActualCompletion) {
    return { xpAwarded: true, xpPoints: effortXp(effort) };
  }
  return { xpAwarded: false, xpPoints: existing.xpPoints ?? 0 };
}

/** Lifetime XP from stored row points (legacy flagged rows fall back to effort). */
export function totalStoredXp(input: {
  habits: { id: string; effort: Effort }[];
  occurrences: { habitId: string; xpAwarded: boolean; xpPoints: number }[];
  tasks: { effort: Effort; xpAwarded: boolean; xpPoints: number }[];
}): number {
  const effortByHabit = new Map(input.habits.map((h) => [h.id, h.effort]));
  let xp = 0;
  for (const occ of input.occurrences) {
    if (occ.xpPoints > 0) {
      xp += occ.xpPoints;
    } else if (occ.xpAwarded) {
      const effort = effortByHabit.get(occ.habitId);
      if (effort) xp += effortXp(effort);
    }
  }
  for (const task of input.tasks) {
    if (task.xpPoints > 0) {
      xp += task.xpPoints;
    } else if (task.xpAwarded) {
      xp += effortXp(task.effort);
    }
  }
  return xp;
}
