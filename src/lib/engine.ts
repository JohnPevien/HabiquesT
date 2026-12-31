// HabiquesT momentum engine — pure functions only.
// All decisions below trace to docs/adr/0001-momentum-replaces-damage.md.
// Time is always injected (`now`, `timezone`) so every computation is deterministic.
// Calendar helpers live in local-time.ts (single source, DST-safe); this
// module re-exports CORRECTION_WINDOW_DAYS and weekStartDayKey for callers
// that already import them from the engine.

import {
  addDaysToDayKey,
  CORRECTION_WINDOW_DAYS,
  dayDiff,
  dayKeyFromDateValue,
  isDayKey,
  localDayKey,
  weekdayOfDayKey,
  weekStartDayKey,
} from "@/lib/local-time";

export { CORRECTION_WINDOW_DAYS, weekStartDayKey };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Effort = "small" | "medium" | "major";

/** How often a habit schedules occurrences. */
export type Schedule =
  | { kind: "daily" }
  | { kind: "weekdays"; days: Weekday[] } // 0=Sunday … 6=Saturday
  | { kind: "times-per-day"; count: number } // quota closes at local day end
  | { kind: "times-per-week"; count: number }; // quota closes at local week end

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type Tag = string; // always normalized via normalizeTag before storage

export interface Goal {
  id: string;
  title: string;
  watchedTags: Tag[];
  /** Optional measurable outcome ("12 books"). Presence + targetDate enables Pace. */
  metric?: { target: number; current: number; unit: string };
  /** Optional target date (YYYY-MM-DD, local). May come from a Campaign. */
  targetDate?: string;
  campaignId?: string;
  /** Player-confirmed only. computeGoalMomentum never flips this. */
  achievedAt?: string;
  createdAt: string;
}

/** One schedule era: `schedule` applies from local day `from` (YYYY-MM-DD) onward. */
export interface ScheduleHistoryEntry {
  from: string;
  schedule: Schedule;
}

export interface Habit {
  id: string;
  title: string;
  tags: Tag[];
  effort: Effort;
  /** Latest schedule. History entries agree with this from the last `from` on. */
  schedule: Schedule;
  /**
   * Schedule eras in ascending `from` order. Schedule edits apply forward
   * only: days before an entry keep the earlier entry's schedule, so past
   * occurrences keep their original credit (backlog #8).
   */
  scheduleHistory?: ScheduleHistoryEntry[];
  /**
   * First excluded local day (YYYY-MM-DD). The day before still counts;
   * from this day on the habit demands nothing and earns nothing new, but
   * pre-archive periods keep their credit and misses.
   */
  archivedAt?: string;
  createdAt: string;
}

/**
 * One scheduled instance of a habit.
 * - date is the LOCAL day key (YYYY-MM-DD), including for times-per-week
 *   habits: completions are stored as daily entries (metCount per day) and
 *   the engine aggregates them into profile weeks. Legacy YYYY-Www week
 *   keys are still read as whole-week records.
 * - status is derived, never trusted as the source of truth; metCount is.
 */
export interface Occurrence {
  id: string;
  habitId: string;
  date: string;
  /** null = day not yet closed (or rest); a number = resolved count. */
  metCount: number | null;
  targetCount: number;
  isRest: boolean;
  status: "pending" | "met" | "partial" | "missed" | "rest";
  /** XP pays once per actual completion — see xpForOccurrenceCompletion. */
  xpAwarded: boolean;
}

export interface Task {
  id: string;
  title: string;
  tags: Tag[];
  effort: Effort;
  /** Optional due date (YYYY-MM-DD). Overdue never penalizes. */
  dueDate: string | null;
  /** Non-null iff completed. Reopening nulls it. */
  completedAt: string | null;
  xpAwarded: boolean;
  createdAt: string;
}

export interface Campaign {
  id: string;
  title: string;
  lengthDays: 30 | 60 | 90;
  startAt: string;
  /** Ends on this local date. Goals persist after; campaign becomes read-only. */
  endAt: string;
  status: "active" | "ended" | "archived";
}

export interface PlayerState {
  goals: Goal[];
  habits: Habit[];
  occurrences: Occurrence[];
  tasks: Task[];
  campaigns: Campaign[];
  /** Lifetime XP total — permanent, never removed. */
  xp: number;
}

export interface EngineContext {
  now: Date;
  /** IANA timezone from the player profile. */
  timezone: string;
  /** Profile week start for times-per-week periods: 0 = Sunday, 1 = Monday. Defaults to Monday (ADR). */
  weekStart?: 0 | 1;
  state: PlayerState;
}

// ---------------------------------------------------------------------------
// Tuning constants (ADR: rolling 7-day window + 2-day correction window)
// ---------------------------------------------------------------------------

/** Rolling Momentum horizon — the last 7 local days. */
export const MOMENTUM_WINDOW_DAYS = 7;

// CORRECTION_WINDOW_DAYS is defined in local-time.ts (single source) and
// re-exported at the top of this module.

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

const TAG_MAX_LENGTH = 30;

/** Case-folds, trims, caps at 30 chars; null when nothing remains. */
export function normalizeTag(raw: string): Tag | null {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, TAG_MAX_LENGTH);
}

// ---------------------------------------------------------------------------
// State constructors — used by UI and tests alike
// ---------------------------------------------------------------------------

let idCounter = 0;
/** Stable-enough unique id for local state; persistence layer remaps anyway. */
export function localId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

export function createInitialState(): PlayerState {
  return {
    goals: [],
    habits: [],
    occurrences: [],
    tasks: [],
    campaigns: [],
    xp: 0,
  };
}

export function addGoal(
  state: PlayerState,
  input: { title: string; watchedTags: string[] } & Partial<Goal>,
) {
  const watchedTags = input.watchedTags
    .map((t) => normalizeTag(t))
    .filter((t): t is Tag => t !== null);
  const goal: Goal = {
    id: localId("goal"),
    title: input.title,
    watchedTags,
    createdAt: input.createdAt ?? new Date().toISOString().slice(0, 10),
    ...(input.metric ? { metric: input.metric } : {}),
    ...(input.targetDate ? { targetDate: input.targetDate } : {}),
    ...(input.campaignId ? { campaignId: input.campaignId } : {}),
    ...(input.achievedAt ? { achievedAt: input.achievedAt } : {}),
  };
  state.goals.push(goal);
  return { state, goal };
}

export function addHabit(state: PlayerState, input: Habit) {
  const habit: Habit = {
    ...input,
    tags: input.tags.map(normalizeTag).filter((t): t is Tag => t !== null),
  };
  state.habits.push(habit);
  return { state, habit };
}

export function addTask(
  state: PlayerState,
  input: Omit<Task, "id" | "completedAt" | "xpAwarded" | "createdAt"> &
    Partial<Pick<Task, "createdAt">>,
) {
  const task: Task = {
    id: localId("task"),
    title: input.title,
    tags: input.tags.map(normalizeTag).filter((t): t is Tag => t !== null),
    effort: input.effort,
    dueDate: input.dueDate,
    completedAt: null,
    xpAwarded: false,
    createdAt: input.createdAt ?? new Date().toISOString().slice(0, 10),
  };
  state.tasks.push(task);
  return { state, task };
}

// ---------------------------------------------------------------------------
// Schedules — which schedule applies on a day, and whether a day is planned
// ---------------------------------------------------------------------------

/** Per-period target implied by a schedule (daily/weekday 1, quotas their count). */
export function targetCountForSchedule(schedule: Schedule): number {
  switch (schedule.kind) {
    case "daily":
    case "weekdays":
      return 1;
    case "times-per-day":
    case "times-per-week":
      return schedule.count > 0 ? schedule.count : 0;
  }
}

/**
 * The schedule in effect on a local day: the latest history entry whose
 * `from` is on/before the day. Days before the first entry use the earliest
 * recorded schedule; days from the last entry on use `habit.schedule`
 * (the latest, per the shared contract).
 */
export function scheduleForDay(habit: Habit, day: string): Schedule {
  const history = habit.scheduleHistory;
  if (!history || history.length === 0) return habit.schedule;
  const sorted = [...history].sort((a, b) =>
    a.from < b.from ? -1 : a.from > b.from ? 1 : 0,
  );
  const last = sorted[sorted.length - 1];
  if (day >= last.from) return habit.schedule;
  let picked = sorted[0].schedule;
  for (const entry of sorted) {
    if (entry.from > day) break;
    picked = entry.schedule;
  }
  return picked;
}

/** Whether a schedule plans anything on this day, ignoring habit active span. */
function scheduleIncludesDay(schedule: Schedule, day: string): boolean {
  switch (schedule.kind) {
    case "daily":
      return true;
    case "weekdays":
      return schedule.days.includes(weekdayOfDayKey(day) as Weekday);
    case "times-per-day":
    case "times-per-week":
      // Quota habits are plannable every active day: times-per-day closes
      // each day, times-per-week accepts a daily entry any day of the week
      // and aggregates by profile week in computeGoalMomentum.
      return schedule.count > 0;
  }
}

/** YYYY-MM-DD prefix of a date-only or ISO-datetime value (no zone needed). */
function dayKeyPrefix(value: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : value;
}

/**
 * Whether the habit is planned on a local day: active span (created … day
 * before `archivedAt`) AND the day's schedule includes the day. Weeks are
 * included — a times-per-week habit is schedulable on every active day.
 */
export function isScheduledOn(habit: Habit, day: string): boolean {
  if (!isDayKey(day)) return false;
  if (day < dayKeyPrefix(habit.createdAt)) return false;
  if (habit.archivedAt && day >= dayKeyPrefix(habit.archivedAt)) return false;
  return scheduleIncludesDay(scheduleForDay(habit, day), day);
}

const WEEK_KEY_PATTERN = /^\d{4}-W\d{2}$/;

/** Monday of an ISO week key (YYYY-Www), as a day key. Legacy week rows only. */
function isoWeekMonday(weekKey: string): string {
  const match = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!match) throw new Error(`Invalid week key "${weekKey}"`);
  const year = Number(match[1]);
  const week = Number(match[2]);
  const jan4 = `${year}-01-04`; // Jan 4 is always in ISO week 1
  const daysSinceMonday = (weekdayOfDayKey(jan4) + 6) % 7;
  const week1Monday = addDaysToDayKey(jan4, -daysSinceMonday);
  return addDaysToDayKey(week1Monday, (week - 1) * 7);
}

/** Weekly count for a profile week, preferring the schedule at its last active day. */
function weeklyCountForWeek(habit: Habit, candidateDays: string[]): number {
  for (const day of candidateDays) {
    const schedule = scheduleForDay(habit, day);
    if (schedule.kind === "times-per-week") return schedule.count;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Momentum — the honest rolling 7-day adherence ratio
// ---------------------------------------------------------------------------

export interface Momentum {
  /** null = "No score yet" — window has no planned periods and no completed tasks. */
  score: number | null;
  evidence: { met: number; total: number };
  /** True iff score === 0 — UI must offer a restart affordance, never a bare zero. */
  restartRecommended: boolean;
}

/**
 * Rolling 7-day adherence for one goal.
 *
 * Denominator ("planned periods") is derived from each watched habit's
 * schedule (via scheduleForDay), not merely from stored rows:
 *   - daily / weekdays / times-per-day: one period per scheduled active
 *     day in the window. A stored row supplies its recorded target and
 *     metCount (original credit preserved across schedule edits); a
 *     closed day with no recorded completion — no row, or a pending row —
 *     is a synthesized miss. Rest days drop out entirely. Rows on
 *     unscheduled days earn nothing.
 *   - times-per-week: one period per profile week (ctx.weekStart,
 *     default Monday). Daily entries' metCounts sum across the week,
 *     capped at the weekly count. A week scores only once closed
 *     (today has passed its last active day), and enters the window when
 *     that last active day is on/after the window start. Legacy week-key
 *     rows score as their profile week and replace daily aggregation for
 *     that week (never both).
 *   - + one period per completed task carrying a watched tag (a completed
 *     task IS a met period by design: tasks reward, never punish)
 * Numerator: met counts — partial quotas contribute proportionally.
 *
 * Open days/weeks never count against the player: today counts only when
 * a resolved row exists (live partial credit, as before), and a pending
 * or missing row today contributes nothing. Archived habits demand
 * nothing from `archivedAt` on but keep all pre-archive periods. An
 * achieved goal demands nothing after its achieved day (backlog #9).
 */
export function computeGoalMomentum(
  goalId: string,
  ctx: EngineContext,
): Momentum {
  const goal = ctx.state.goals.find((g) => g.id === goalId);
  if (!goal) {
    throw new Error(`computeGoalMomentum: no goal ${goalId}`);
  }

  const watched = new Set(goal.watchedTags);
  const weekStart: 0 | 1 = ctx.weekStart ?? 1;
  const today = localDayKey(ctx.now, ctx.timezone);
  const windowStart = addDaysToDayKey(today, -(MOMENTUM_WINDOW_DAYS - 1));
  const achievedDay = goal.achievedAt
    ? dayKeyFromDateValue(goal.achievedAt, ctx.timezone)
    : null;
  const demandedAfterAchieved = (day: string) =>
    achievedDay !== null && day > achievedDay;

  let met = 0;
  let total = 0;

  const occurrencesByHabit = new Map<string, Occurrence[]>();
  for (const occ of ctx.state.occurrences) {
    const list = occurrencesByHabit.get(occ.habitId);
    if (list) list.push(occ);
    else occurrencesByHabit.set(occ.habitId, [occ]);
  }

  for (const habit of ctx.state.habits) {
    if (!habit.tags.some((t) => watched.has(t))) continue;

    const createdDay = dayKeyFromDateValue(habit.createdAt, ctx.timezone);
    const archivedDay = habit.archivedAt
      ? dayKeyFromDateValue(habit.archivedAt, ctx.timezone)
      : null;
    const isActiveOn = (day: string) =>
      day >= createdDay && (archivedDay === null || day < archivedDay);

    // Split stored rows: daily entries by date (a resolved row beats a
    // rest row beats a pending duplicate), legacy week rows by profile week.
    const dailyByDate = new Map<string, Occurrence>();
    const legacyByWeek = new Map<string, Occurrence>();
    const legacyRestWeeks = new Set<string>();
    for (const row of occurrencesByHabit.get(habit.id) ?? []) {
      if (WEEK_KEY_PATTERN.test(row.date)) {
        const key = weekStartDayKey(isoWeekMonday(row.date), weekStart);
        if (row.isRest) legacyRestWeeks.add(key);
        else if (!legacyByWeek.has(key)) legacyByWeek.set(key, row);
      } else if (isDayKey(row.date)) {
        const rank = (o: Occurrence) =>
          o.isRest ? 1 : o.metCount !== null ? 2 : 0;
        const existing = dailyByDate.get(row.date);
        if (!existing || rank(row) > rank(existing)) {
          dailyByDate.set(row.date, row);
        }
      }
    }

    // Daily-kind periods, one per scheduled active day in the window.
    for (let i = 0; i < MOMENTUM_WINDOW_DAYS; i++) {
      const day = addDaysToDayKey(windowStart, i);
      if (!isActiveOn(day) || demandedAfterAchieved(day)) continue;
      const schedule = scheduleForDay(habit, day);
      if (schedule.kind === "times-per-week") continue; // weekly bucket below
      if (!scheduleIncludesDay(schedule, day)) continue;
      const target = targetCountForSchedule(schedule);
      if (target <= 0) continue;

      const row = dailyByDate.get(day);
      if (row?.isRest) continue; // rest drops out entirely
      const rowTarget = row && row.targetCount > 0 ? row.targetCount : target;

      if (row && row.metCount !== null) {
        // Resolved row: recorded credit, including live credit today.
        total += rowTarget;
        met += Math.min(Math.max(row.metCount, 0), rowTarget);
      } else if (day < today) {
        // Closed day with no recorded completion: synthesized miss.
        total += rowTarget;
      }
      // Open today with no resolved row: contributes nothing.
    }

    // Weekly periods: profile weeks overlapping the window.
    let weekCursor = weekStartDayKey(windowStart, weekStart);
    while (weekCursor <= today) {
      const weekStartDay = weekCursor;
      const weekEndDay = addDaysToDayKey(weekCursor, 6);
      weekCursor = addDaysToDayKey(weekCursor, 7);

      const activeFrom = createdDay > weekStartDay ? createdDay : weekStartDay;
      const activeTo =
        archivedDay !== null && archivedDay <= weekEndDay
          ? addDaysToDayKey(archivedDay, -1)
          : weekEndDay;
      if (activeFrom > activeTo) continue; // habit not active this week
      const effectiveEnd = activeTo;
      if (effectiveEnd < windowStart) continue; // aged out of the window
      if (effectiveEnd >= today) continue; // open week: not scored yet
      if (demandedAfterAchieved(effectiveEnd)) continue;
      if (legacyRestWeeks.has(weekStartDay)) continue;

      const legacy = legacyByWeek.get(weekStartDay);
      if (legacy) {
        const legacyTarget = legacy.targetCount > 0 ? legacy.targetCount : 0;
        if (legacyTarget <= 0) continue;
        total += legacyTarget;
        met += Math.min(Math.max(legacy.metCount ?? 0, 0), legacyTarget);
        continue;
      }

      const weeklyCount = weeklyCountForWeek(habit, [
        effectiveEnd,
        weekEndDay,
        weekStartDay,
      ]);
      if (weeklyCount <= 0) continue;

      let weekMet = 0;
      for (let offset = 0; offset < 7; offset++) {
        const day = addDaysToDayKey(weekStartDay, offset);
        if (day < activeFrom || day > activeTo) continue;
        if (scheduleForDay(habit, day).kind !== "times-per-week") continue;
        const row = dailyByDate.get(day);
        if (!row || row.isRest || row.metCount === null) continue;
        weekMet += Math.max(row.metCount, 0);
      }
      total += weeklyCount;
      met += Math.min(weekMet, weeklyCount);
    }
  }

  // Completed tagged tasks: one met period each, once (reopen nulls completedAt).
  for (const task of ctx.state.tasks) {
    if (task.completedAt === null) continue;
    if (!task.tags.some((t) => watched.has(t))) continue;
    const completedDay = localDayKey(new Date(task.completedAt), ctx.timezone);
    if (completedDay < windowStart || completedDay > today) continue;
    if (demandedAfterAchieved(completedDay)) continue;

    total += 1;
    met += 1;
  }

  if (total === 0) {
    return {
      score: null,
      evidence: { met: 0, total: 0 },
      restartRecommended: false,
    };
  }

  const score = Math.round((met / total) * 100);
  return { score, evidence: { met, total }, restartRecommended: score === 0 };
}

// ---------------------------------------------------------------------------
// XP and level — permanent growth
// ---------------------------------------------------------------------------

export function effortXp(effort: Effort): number {
  return effort === "small" ? 5 : effort === "medium" ? 10 : 20;
}

/** XP paid once per actual completion; 0 when already paid. Effort-scaled. */
export function xpForOccurrenceCompletion(
  occ: Occurrence,
  habit: Habit,
): number {
  if (occ.xpAwarded || occ.metCount === null || occ.metCount === 0) return 0;
  if (occ.isRest || occ.status === "missed") return 0;
  return effortXp(habit.effort);
}

/** Task XP — same once-only contract. */
export function xpForTaskCompletion(task: Task): number {
  if (task.xpAwarded || task.completedAt === null) return 0;
  return effortXp(task.effort);
}

/**
 * Gentle increasing curve, no cap: level N costs 10 × N XP (cumulative 5·N·(N+1)).
 * Level 1 at 0 XP; level 2 at 10; level 3 at 30; level 4 at 60 …
 */
export function levelFromXp(xp: number): {
  level: number;
  xpIntoLevel: number;
  xpForNext: number;
} {
  let level = 1;
  let remaining = xp;
  // Cost of the NEXT level from the current one is 10 × (level).
  while (remaining >= 10 * level) {
    remaining -= 10 * level;
    level += 1;
  }
  return { level, xpIntoLevel: remaining, xpForNext: 10 * level };
}

// ---------------------------------------------------------------------------
// Pace — optional metric vs elapsed time
// ---------------------------------------------------------------------------

export type PaceStatus = "ahead" | "on-pace" | "behind";

/**
 * Only when the goal has BOTH a metric and a target date (ADR: "Optional
 * metric-based pace"). Compares metric progress against elapsed time fraction.
 * ahead: ≥ 110% of the expected fraction · behind: ≤ 60% · else on-pace.
 */
export function computePace(
  goal: Goal,
  ctx: { now: Date; timezone: string },
): {
  status: PaceStatus;
  expectedFraction: number;
  actualFraction: number;
} | null {
  if (!goal.metric || !goal.targetDate) return null;
  if (!(goal.metric.target > 0)) return null;

  // Calendar-day math throughout: a date-only createdAt/targetDate is
  // already a local day key (parsing it as an instant would shift it in
  // western zones), and dayDiff counts calendar days, so DST transitions
  // inside the span cannot skew elapsed time (backlog #4).
  const start = dayKeyFromDateValue(goal.createdAt, ctx.timezone);
  const end = dayKeyFromDateValue(goal.targetDate, ctx.timezone);
  const today = localDayKey(ctx.now, ctx.timezone);
  if (end <= start) return null;

  const elapsed = Math.max(0, dayDiff(start, today));
  const span = dayDiff(start, end);
  if (span <= 0) return null;

  const expectedFraction = Math.min(1, elapsed / span);
  const actualFraction = goal.metric.current / goal.metric.target;

  const ratio =
    expectedFraction === 0
      ? actualFraction > 0
        ? Infinity
        : 1
      : actualFraction / expectedFraction;
  const status: PaceStatus =
    ratio >= 1.1 ? "ahead" : ratio <= 0.6 ? "behind" : "on-pace";
  return { status, expectedFraction, actualFraction };
}

// ---------------------------------------------------------------------------
// Occurrence lifecycle — day closure, rest, correction window
// ---------------------------------------------------------------------------

/** All occurrences scheduled for a given local date key (or week key). */
export function occurrencesForDate(
  occurrences: Occurrence[],
  date: string,
): Occurrence[] {
  return occurrences.filter((o) => o.date === date);
}

/**
 * Occurrences whose date is today or within the previous two closed local days.
 * Everything else is locked — derived, never stored.
 */
export function occurrencesEditable(
  occurrences: Occurrence[],
  ctx: { now: Date; timezone: string },
): string[] {
  const today = localDayKey(ctx.now, ctx.timezone);
  const oldest = addDaysToDayKey(today, -CORRECTION_WINDOW_DAYS);
  const editable: string[] = [];
  for (const occ of occurrences) {
    if (occ.date <= today && occ.date >= oldest) {
      editable.push(occ.date);
    }
  }
  return [...new Set(editable)].sort();
}

/** Mark an occurrence met (fully or partially) — the correction-window action. */
export function markOccurrence(
  occ: Occurrence,
  input: { metCount: number; now: Date; timezone: string },
): Occurrence {
  const today = localDayKey(input.now, input.timezone);
  const oldest = addDaysToDayKey(today, -CORRECTION_WINDOW_DAYS);
  if (occ.date < oldest || occ.date > today) {
    throw new Error(
      `markOccurrence: ${occ.date} is outside the correction window (${oldest}..${today})`,
    );
  }
  const metCount = Math.max(0, Math.min(input.metCount, occ.targetCount));
  const status: Occurrence["status"] = occ.isRest
    ? "rest"
    : metCount === 0
      ? "missed"
      : metCount >= occ.targetCount
        ? "met"
        : "partial";
  return { ...occ, metCount, status };
}

/** Mark a day as rest — drops out of scoring entirely, retroactively OK in-window. */
export function restOccurrence(
  occ: Occurrence,
  ctx: { now: Date; timezone: string },
): Occurrence {
  const today = localDayKey(ctx.now, ctx.timezone);
  const oldest = addDaysToDayKey(today, -CORRECTION_WINDOW_DAYS);
  if (occ.date < oldest || occ.date > today) {
    throw new Error(
      `restOccurrence: ${occ.date} is outside the correction window (${oldest}..${today})`,
    );
  }
  return {
    ...occ,
    isRest: true,
    metCount: null,
    targetCount: occ.targetCount,
    status: "rest",
  };
}

// ---------------------------------------------------------------------------
// Task lifecycle
// ---------------------------------------------------------------------------

export function completeTask(task: Task, ctx: { now: Date }): Task {
  if (task.completedAt) return task; // idempotent — completing twice changes nothing
  return { ...task, completedAt: ctx.now.toISOString() };
}

export function reopenTask(task: Task, ctx: { now: Date }): Task {
  void ctx;
  if (task.completedAt === null) return task;
  // Reopening nulls completedAt (momentum credit leaves) but keeps xpAwarded —
  // XP already paid stays paid; re-completing must not double-pay.
  return { ...task, completedAt: null };
}
