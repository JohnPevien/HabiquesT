"use server";

// Player mutations. Every action stamps user_id from the verified session —
// the client never supplies ownership. Momentum is always recomputed from
// events by the pure engine, so these actions only record facts.

import { and, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import { db } from "@/db/client";
import {
  campaigns,
  goals,
  habits,
  occurrences,
  profiles,
  tasks,
} from "@/db/schema";
import { requireProfile } from "@/db/guard";
import {
  awardPoints,
  isCampaignEnded,
  nextScheduleHistory,
  normalizeTags,
  parseQueuedAt,
  scheduleEffectiveFrom,
  schedulesEqual,
  storedTargetCountForSchedule,
  validateCampaignExtension,
  validateDayKey,
  validateDisplayName,
  validateEffort,
  validateId,
  validateMetric,
  validateMode,
  validateSchedule,
  validateTheme,
  validateTimezone,
  validateTitle,
  validateWeekStart,
} from "@/lib/action-validation";
import {
  effortXp,
  isScheduledOn,
  scheduleForDay,
  type Effort,
  type Goal,
  type Habit,
  type Schedule,
} from "@/lib/engine";
import {
  CORRECTION_WINDOW_DAYS,
  addDaysToDayKey,
  localDayKey,
} from "@/lib/local-time";

// Resolve the signed-in profile once per action — owns userId + timezone.
async function actingAs() {
  const profile = await requireProfile();
  return { userId: profile.userId, timezone: profile.timezone };
}

function todayIn(timezone: string, now: Date = new Date()): string {
  return localDayKey(now, timezone);
}

/** Enforce the correction window (today + previous two closed local days). */
function assertCorrectionWindow(date: string, timezone: string): string {
  const today = todayIn(timezone);
  const oldest = addDaysToDayKey(today, -CORRECTION_WINDOW_DAYS);
  if (date < oldest || date > today) {
    throw new Error(
      `Date ${date} is outside the correction window (${oldest}..${today})`,
    );
  }
  return today;
}

type HabitRow = typeof habits.$inferSelect;

/** DB habit row → engine Habit (for scheduleForDay / isScheduledOn). */
function toEngineHabit(row: HabitRow): Habit {
  return {
    id: row.id,
    title: row.title,
    tags: (row.tags ?? []) as string[],
    effort: row.effort as Effort,
    schedule: row.schedule as Schedule,
    ...(row.scheduleHistory && row.scheduleHistory.length > 0
      ? { scheduleHistory: row.scheduleHistory }
      : {}),
    ...(row.archivedAt ? { archivedAt: row.archivedAt } : {}),
    createdAt: row.createdAt,
  };
}

async function loadOwnedHabit(
  userId: string,
  habitId: string,
): Promise<HabitRow> {
  const [habit] = await db
    .select()
    .from(habits)
    .where(and(eq(habits.id, habitId), eq(habits.userId, userId)));
  if (!habit) throw new Error("Habit not found");
  return habit;
}

/** Refuse to record on a day the habit's effective schedule does not plan. */
function assertScheduledDay(habit: HabitRow, date: string) {
  if (isScheduledOn(toEngineHabit(habit), date)) return;
  if (habit.archivedAt && date >= habit.archivedAt) {
    throw new Error(
      `Habit is archived from ${habit.archivedAt} — ${date} cannot be recorded`,
    );
  }
  if (date < habit.createdAt) {
    throw new Error(`Habit did not exist on ${date}`);
  }
  throw new Error(`Habit is not scheduled on ${date}`);
}

async function loadOwnedCampaign(userId: string, campaignId: string) {
  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.userId, userId)));
  if (!campaign) throw new Error("Campaign not found");
  return campaign;
}

function assertCampaignJoinable(
  campaign: { status: string; endAt: string },
  today: string,
) {
  if (isCampaignEnded(campaign, today)) {
    throw new Error(
      "Campaign has ended — goals can only join an active campaign",
    );
  }
}

// ---------------------------------------------------------------------------
// Profile — allowlisted, validated settings (backlog #3)
// ---------------------------------------------------------------------------

export async function updateProfile(input: {
  displayName?: string;
  timezone?: string;
  weekStart?: 0 | 1;
  mode?: "rpg" | "anime" | "arcade";
  theme?: "system" | "light" | "dark";
}) {
  const { userId } = await actingAs();
  // Read fields explicitly: anything else the client sends is ignored, so a
  // forged payload can never rewrite ownership or XP-adjacent columns.
  const fields = (input ?? {}) as Record<string, unknown>;
  const patch: {
    displayName?: string;
    timezone?: string;
    weekStart?: 0 | 1;
    mode?: "rpg" | "anime" | "arcade";
    theme?: "system" | "light" | "dark";
  } = {};
  if (fields.displayName !== undefined) {
    patch.displayName = validateDisplayName(fields.displayName);
  }
  if (fields.timezone !== undefined) {
    patch.timezone = validateTimezone(fields.timezone);
  }
  if (fields.weekStart !== undefined) {
    patch.weekStart = validateWeekStart(fields.weekStart);
  }
  if (fields.mode !== undefined) {
    patch.mode = validateMode(fields.mode);
  }
  if (fields.theme !== undefined) {
    patch.theme = validateTheme(fields.theme);
  }
  if (Object.keys(patch).length === 0) return;
  await db
    .update(profiles)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(profiles.userId, userId));
  revalidatePath("/");
}

// ---------------------------------------------------------------------------
// Campaigns (backlog #5)
// ---------------------------------------------------------------------------

export async function createCampaign(input: {
  title: string;
  lengthDays: 30 | 60 | 90;
}) {
  const { userId, timezone } = await actingAs();
  const title = validateTitle(input.title, "Campaign title");
  if (
    input.lengthDays !== 30 &&
    input.lengthDays !== 60 &&
    input.lengthDays !== 90
  ) {
    throw new Error("Campaign length must be 30, 60 or 90 days");
  }
  const startAt = todayIn(timezone);
  // endAt is the first excluded date: start + lengthDays.
  const endAt = addDaysToDayKey(startAt, input.lengthDays);
  const [row] = await db
    .insert(campaigns)
    .values({ userId, title, lengthDays: input.lengthDays, startAt, endAt })
    .returning();
  revalidatePath("/");
  return row;
}

export async function extendCampaign(input: {
  campaignId: string;
  newEndAt: string;
}) {
  const { userId, timezone } = await actingAs();
  const campaign = await loadOwnedCampaign(userId, input.campaignId);
  if (campaign.status === "archived") {
    throw new Error(
      "Campaign is archived — archived campaigns cannot be extended",
    );
  }
  const newEndAt = validateCampaignExtension({
    currentEndAt: campaign.endAt,
    todayKey: todayIn(timezone),
    newEndAt: input.newEndAt,
  });
  await db
    .update(campaigns)
    .set({ endAt: newEndAt, status: "active" })
    .where(
      and(eq(campaigns.id, input.campaignId), eq(campaigns.userId, userId)),
    );
  revalidatePath("/");
}

/** Complete early: the campaign ends today (today >= endAt reads as ended). */
export async function completeCampaign(input: { campaignId: string }) {
  const { userId, timezone } = await actingAs();
  const campaign = await loadOwnedCampaign(userId, input.campaignId);
  if (campaign.status === "archived") {
    throw new Error("Campaign is archived");
  }
  const today = todayIn(timezone);
  if (isCampaignEnded(campaign, today)) {
    // Already ended: keep the original end date; just persist the status if
    // the stored row still says active past its end date.
    if (campaign.status !== "ended") {
      await db
        .update(campaigns)
        .set({ status: "ended" })
        .where(
          and(eq(campaigns.id, input.campaignId), eq(campaigns.userId, userId)),
        );
      revalidatePath("/");
    }
    return;
  }
  await db
    .update(campaigns)
    .set({ status: "ended", endAt: today })
    .where(
      and(eq(campaigns.id, input.campaignId), eq(campaigns.userId, userId)),
    );
  revalidatePath("/");
}

export async function archiveCampaign(input: { campaignId: string }) {
  const { userId } = await actingAs();
  const campaign = await loadOwnedCampaign(userId, input.campaignId);
  if (campaign.status === "archived") return;
  await db
    .update(campaigns)
    .set({ status: "archived" })
    .where(
      and(eq(campaigns.id, input.campaignId), eq(campaigns.userId, userId)),
    );
  revalidatePath("/");
}

// ---------------------------------------------------------------------------
// Goals (backlog #4 pace/metric, #9 editing)
// ---------------------------------------------------------------------------

export async function createGoal(input: {
  title: string;
  watchedTags: string[];
  metric?: { target: number; current: number; unit: string };
  targetDate?: string;
  campaignId?: string;
}) {
  const { userId, timezone } = await actingAs();
  const title = validateTitle(input.title, "Goal title");
  const watchedTags = normalizeTags(input.watchedTags ?? []);
  const metric =
    input.metric !== undefined ? validateMetric(input.metric) : undefined;
  const targetDate =
    input.targetDate !== undefined
      ? validateDayKey(input.targetDate)
      : undefined;
  const today = todayIn(timezone);
  const campaignId =
    input.campaignId !== undefined
      ? validateId(input.campaignId, "Campaign id")
      : undefined;
  if (campaignId !== undefined) {
    const campaign = await loadOwnedCampaign(userId, campaignId);
    assertCampaignJoinable(campaign, today);
  }
  const [row] = await db
    .insert(goals)
    .values({
      userId,
      title,
      watchedTags,
      ...(metric ? { metric } : {}),
      ...(targetDate ? { targetDate } : {}),
      ...(campaignId !== undefined ? { campaignId } : {}),
      createdAt: today,
    })
    .returning();
  revalidatePath("/");
  return row;
}

/**
 * Edit a goal. Explicit nulls clear metric / target date / campaign
 * membership (pace needs metric + date, so clearing either removes it).
 * Joining an ended campaign is refused; keeping an existing ended
 * membership unchanged while editing other fields is allowed.
 */
export async function updateGoal(input: {
  goalId: string;
  title: string;
  watchedTags: string[];
  metric: NonNullable<Goal["metric"]> | null;
  targetDate: string | null;
  campaignId: string | null;
}) {
  const { userId, timezone } = await actingAs();
  let campaignId: string | null = null;
  if (input.campaignId !== null) {
    campaignId = validateId(input.campaignId, "Campaign id");
  }

  const [goal] = await db
    .select()
    .from(goals)
    .where(and(eq(goals.id, input.goalId), eq(goals.userId, userId)));
  if (!goal) throw new Error("Goal not found");

  const title = validateTitle(input.title, "Goal title");
  const watchedTags = normalizeTags(input.watchedTags ?? []);
  const metric = input.metric === null ? null : validateMetric(input.metric);
  const targetDate =
    input.targetDate === null ? null : validateDayKey(input.targetDate);

  if (campaignId !== null && campaignId !== goal.campaignId) {
    const campaign = await loadOwnedCampaign(userId, campaignId);
    assertCampaignJoinable(campaign, todayIn(timezone));
  }

  await db
    .update(goals)
    .set({ title, watchedTags, metric, targetDate, campaignId })
    .where(and(eq(goals.id, input.goalId), eq(goals.userId, userId)));
  revalidatePath("/");
}

export async function achieveGoal(input: { goalId: string }) {
  const { userId } = await actingAs();
  await db
    .update(goals)
    .set({ achievedAt: new Date() })
    .where(and(eq(goals.id, input.goalId), eq(goals.userId, userId)));
  revalidatePath("/");
}

export async function deleteGoal(input: { goalId: string }) {
  const { userId } = await actingAs();
  await db
    .delete(goals)
    .where(and(eq(goals.id, input.goalId), eq(goals.userId, userId)));
  revalidatePath("/");
}

// ---------------------------------------------------------------------------
// Habits + occurrences (backlog #8 editing/archiving, forward-only schedules)
// ---------------------------------------------------------------------------

export async function createHabit(input: {
  title: string;
  tags: string[];
  effort: Effort;
  schedule: Schedule;
}) {
  const { userId, timezone } = await actingAs();
  const title = validateTitle(input.title, "Habit title");
  const tags = normalizeTags(input.tags ?? []);
  const effort = validateEffort(input.effort);
  const schedule = validateSchedule(input.schedule);
  const createdAt = todayIn(timezone);
  const [row] = await db
    .insert(habits)
    .values({
      userId,
      title,
      tags,
      effort,
      schedule,
      scheduleHistory: [{ from: createdAt, schedule }],
      createdAt,
    })
    .returning();
  revalidatePath("/");
  return row;
}

/**
 * Edit title/tags/effort/schedule. A schedule change applies forward only:
 * from today when today has no recorded occurrence, from tomorrow when it
 * does — recorded days keep the schedule that governed them.
 */
export async function updateHabit(input: {
  habitId: string;
  title: string;
  tags: string[];
  effort: Effort;
  schedule: Schedule;
}) {
  const { userId, timezone } = await actingAs();
  const habit = await loadOwnedHabit(userId, input.habitId);
  if (habit.archivedAt) {
    throw new Error("Habit is archived — its history is preserved as-is");
  }
  const title = validateTitle(input.title, "Habit title");
  const tags = normalizeTags(input.tags ?? []);
  const effort = validateEffort(input.effort);
  const schedule = validateSchedule(input.schedule);

  const today = todayIn(timezone);
  const currentSchedule = validateSchedule(habit.schedule);
  const scheduleChanged = !schedulesEqual(currentSchedule, schedule);

  const patch: {
    title: string;
    tags: string[];
    effort: Effort;
    schedule: Schedule;
    scheduleHistory?: { from: string; schedule: Schedule }[];
  } = { title, tags, effort, schedule };

  if (scheduleChanged) {
    const todaysRows = await db
      .select()
      .from(occurrences)
      .where(
        and(
          eq(occurrences.habitId, input.habitId),
          eq(occurrences.userId, userId),
          eq(occurrences.date, today),
        ),
      );
    const effectiveFrom = scheduleEffectiveFrom(today, todaysRows.length > 0);
    patch.scheduleHistory = nextScheduleHistory({
      schedule: currentSchedule,
      scheduleHistory: habit.scheduleHistory,
      createdAt: habit.createdAt,
      newSchedule: schedule,
      effectiveFrom,
    });
  }

  await db
    .update(habits)
    .set(patch)
    .where(and(eq(habits.id, input.habitId), eq(habits.userId, userId)));
  revalidatePath("/");
}

/**
 * Archive from today: today is the first excluded day; history is kept.
 * The IS NULL guard makes the first archival win atomically — a racing or
 * repeated call can never move the archive date.
 */
export async function archiveHabit(input: { habitId: string }) {
  const { userId, timezone } = await actingAs();
  const habit = await loadOwnedHabit(userId, input.habitId);
  if (habit.archivedAt) return; // already archived: date is immutable
  await db
    .update(habits)
    .set({ archivedAt: todayIn(timezone) })
    .where(
      and(
        eq(habits.id, input.habitId),
        eq(habits.userId, userId),
        isNull(habits.archivedAt),
      ),
    );
  revalidatePath("/");
}

export async function deleteHabit(input: { habitId: string }) {
  const { userId } = await actingAs();
  await db
    .delete(habits)
    .where(and(eq(habits.id, input.habitId), eq(habits.userId, userId)));
  revalidatePath("/");
}

function occurrenceStatus(metCount: number, targetCount: number) {
  return metCount <= 0 ? "missed" : metCount >= targetCount ? "met" : "partial";
}

/**
 * Record a completion / correction for a habit on a local day. Times-per-week
 * habits store one daily entry (metCount for that day); the engine aggregates
 * daily entries into profile weeks. First actual completion stores its XP
 * points permanently; later corrections/rest never claw them back.
 *
 * One atomic upsert on (habit, day): the conflict guard applies the write
 * only when the row still belongs to the caller and was last changed at or
 * before this action's own time (queuedAt for offline replays, server now
 * otherwise) — so a replay queued before a newer edit loses, while a second
 * queued edit taken after the first still lands even if it replays earlier.
 * The CASE preserves already-paid XP points inside the same statement.
 */
export async function setOccurrence(input: {
  habitId: string;
  date: string;
  metCount: number;
  queuedAt?: string;
}) {
  const { userId, timezone } = await actingAs();
  const now = new Date();
  const actionAt = parseQueuedAt(input.queuedAt, now) ?? now;
  const date = validateDayKey(input.date);
  if (
    typeof input.metCount !== "number" ||
    !Number.isInteger(input.metCount) ||
    input.metCount < 0
  ) {
    throw new Error("metCount must be a non-negative integer");
  }
  assertCorrectionWindow(date, timezone);

  const habit = await loadOwnedHabit(userId, input.habitId);
  assertScheduledDay(habit, date);
  const schedule = scheduleForDay(toEngineHabit(habit), date);
  const targetCount = storedTargetCountForSchedule(schedule);
  const metCount = Math.min(input.metCount, targetCount);
  const xp = awardPoints(
    { xpAwarded: false, xpPoints: 0 },
    habit.effort as Effort,
    metCount > 0,
  );
  const status = occurrenceStatus(metCount, targetCount);

  await db
    .insert(occurrences)
    .values({
      userId,
      habitId: input.habitId,
      date,
      targetCount,
      metCount,
      isRest: false,
      status,
      xpAwarded: xp.xpAwarded,
      xpPoints: xp.xpPoints,
      updatedAt: actionAt,
    })
    .onConflictDoUpdate({
      target: [occurrences.habitId, occurrences.date],
      set: {
        metCount,
        targetCount,
        isRest: false,
        status,
        xpAwarded: sql`${occurrences.xpAwarded} or excluded.xp_awarded`,
        xpPoints: sql`case when ${occurrences.xpAwarded} and ${occurrences.xpPoints} > 0 then ${occurrences.xpPoints} when excluded.xp_awarded then excluded.xp_points else ${occurrences.xpPoints} end`,
        updatedAt: actionAt,
      },
      setWhere: sql`${occurrences.userId} = ${userId} and ${occurrences.updatedAt} <= excluded.updated_at`,
    });
  revalidatePath("/");
}

/**
 * Mark a day as rest — drops out of Momentum entirely (ADR: rest). Same
 * atomic upsert + action-time guard as setOccurrence; the CASE keeps any
 * already-paid XP points intact through the rest.
 */
export async function setRest(input: {
  habitId: string;
  date: string;
  queuedAt?: string;
}) {
  const { userId, timezone } = await actingAs();
  const now = new Date();
  const actionAt = parseQueuedAt(input.queuedAt, now) ?? now;
  const date = validateDayKey(input.date);
  assertCorrectionWindow(date, timezone);

  const habit = await loadOwnedHabit(userId, input.habitId);
  assertScheduledDay(habit, date);
  const schedule = scheduleForDay(toEngineHabit(habit), date);
  const targetCount = storedTargetCountForSchedule(schedule);

  await db
    .insert(occurrences)
    .values({
      userId,
      habitId: input.habitId,
      date,
      targetCount,
      isRest: true,
      status: "rest",
      metCount: null,
      xpAwarded: false,
      xpPoints: 0,
      updatedAt: actionAt,
    })
    .onConflictDoUpdate({
      target: [occurrences.habitId, occurrences.date],
      set: {
        isRest: true,
        metCount: null,
        status: "rest",
        xpAwarded: sql`${occurrences.xpAwarded} or excluded.xp_awarded`,
        xpPoints: sql`case when ${occurrences.xpAwarded} and ${occurrences.xpPoints} > 0 then ${occurrences.xpPoints} when excluded.xp_awarded then excluded.xp_points else ${occurrences.xpPoints} end`,
        updatedAt: actionAt,
      },
      setWhere: sql`${occurrences.userId} = ${userId} and ${occurrences.updatedAt} <= excluded.updated_at`,
    });
  revalidatePath("/");
}

// ---------------------------------------------------------------------------
// Tasks — XP pays once at first completion and stays paid (ADR)
// ---------------------------------------------------------------------------

export async function createTask(input: {
  title: string;
  tags: string[];
  effort: Effort;
  dueDate: string | null;
}) {
  const { userId, timezone } = await actingAs();
  const title = validateTitle(input.title, "Task title");
  const tags = normalizeTags(input.tags ?? []);
  const effort = validateEffort(input.effort);
  const dueDate = input.dueDate === null ? null : validateDayKey(input.dueDate);
  const [row] = await db
    .insert(tasks)
    .values({
      userId,
      title,
      tags,
      effort,
      dueDate,
      createdAt: todayIn(timezone),
    })
    .returning();
  revalidatePath("/");
  return row;
}

async function loadOwnedTask(userId: string, taskId: string) {
  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId)));
  if (!task) throw new Error("Task not found");
  return task;
}

/**
 * Complete a task in one guarded update. The award lands exactly once: the
 * CASE keeps the first completedAt and any stored points, while updated_at
 * still advances to this action's time — so a duplicate completion moves
 * the conflict timestamp (later stale replays lose) without moving the
 * completion instant. The guard applies the write only for the owner and
 * only when the row was last changed at or before the action time.
 */
export async function completeTaskAction(input: {
  taskId: string;
  queuedAt?: string;
}) {
  const { userId } = await actingAs();
  const now = new Date();
  const actionAt = parseQueuedAt(input.queuedAt, now) ?? now;
  const task = await loadOwnedTask(userId, input.taskId);
  const points = effortXp(task.effort as Effort);
  const actionIso = actionAt.toISOString();
  await db
    .update(tasks)
    .set({
      completedAt: sql`case when ${tasks.completedAt} is null then ${actionIso} else ${tasks.completedAt} end`,
      xpAwarded: true,
      xpPoints: sql`case when ${tasks.xpAwarded} and ${tasks.xpPoints} > 0 then ${tasks.xpPoints} else ${points} end`,
      updatedAt: actionAt,
    })
    .where(
      and(
        eq(tasks.id, input.taskId),
        eq(tasks.userId, userId),
        sql`${tasks.updatedAt} <= ${actionIso}`,
      ),
    );
  revalidatePath("/");
}

/**
 * Reopen a task under the same action-time guard. Always writes (advancing
 * updated_at) even when already open; xpAwarded/xpPoints are untouched —
 * XP already paid stays paid.
 */
export async function reopenTaskAction(input: {
  taskId: string;
  queuedAt?: string;
}) {
  const { userId } = await actingAs();
  const now = new Date();
  const actionAt = parseQueuedAt(input.queuedAt, now) ?? now;
  await loadOwnedTask(userId, input.taskId);
  await db
    .update(tasks)
    .set({ completedAt: null, updatedAt: actionAt })
    .where(
      and(
        eq(tasks.id, input.taskId),
        eq(tasks.userId, userId),
        sql`${tasks.updatedAt} <= ${actionAt.toISOString()}`,
      ),
    );
  revalidatePath("/");
}

export async function deleteTask(input: { taskId: string }) {
  const { userId } = await actingAs();
  await db
    .delete(tasks)
    .where(and(eq(tasks.id, input.taskId), eq(tasks.userId, userId)));
  revalidatePath("/");
}

// ---------------------------------------------------------------------------
// Setup wizard — one-shot goal + first action (no interactive transactions:
// neon-http cannot run them, so validate upfront and compensate on failure)
// ---------------------------------------------------------------------------

export async function completeSetup(input: {
  goalTitle: string;
  tags: string[];
  campaignId?: string;
  action:
    | { kind: "habit"; title: string; effort?: Effort; schedule?: Schedule }
    | { kind: "task"; title: string; effort?: Effort; dueDate?: string | null };
}) {
  const { userId, timezone } = await actingAs();
  const goalTitle = validateTitle(input.goalTitle, "Goal title");
  const tags = normalizeTags(input.tags ?? []);
  if (
    !input.action ||
    typeof input.action !== "object" ||
    (input.action.kind !== "habit" && input.action.kind !== "task")
  ) {
    throw new Error('Action kind must be "habit" or "task"');
  }
  const today = todayIn(timezone);
  const campaignId =
    input.campaignId !== undefined
      ? validateId(input.campaignId, "Campaign id")
      : undefined;
  if (campaignId !== undefined) {
    const campaign = await loadOwnedCampaign(userId, campaignId);
    assertCampaignJoinable(campaign, today);
  }

  const actionTitle = validateTitle(
    input.action.title,
    input.action.kind === "habit" ? "Habit title" : "Task title",
  );
  const actionEffort = validateEffort(
    input.action.effort ?? (input.action.kind === "habit" ? "medium" : "small"),
  );
  const validatedAction =
    input.action.kind === "habit"
      ? {
          kind: "habit" as const,
          title: actionTitle,
          effort: actionEffort,
          schedule: validateSchedule(
            input.action.schedule ?? { kind: "daily" },
          ),
        }
      : {
          kind: "task" as const,
          title: actionTitle,
          effort: actionEffort,
          dueDate:
            input.action.dueDate == null
              ? null
              : validateDayKey(input.action.dueDate),
        };

  const [goal] = await db
    .insert(goals)
    .values({
      userId,
      title: goalTitle,
      watchedTags: tags,
      ...(campaignId !== undefined ? { campaignId } : {}),
      createdAt: today,
    })
    .returning();

  try {
    if (validatedAction.kind === "habit") {
      const [habit] = await db
        .insert(habits)
        .values({
          userId,
          title: validatedAction.title,
          tags,
          effort: validatedAction.effort,
          schedule: validatedAction.schedule,
          scheduleHistory: [
            { from: today, schedule: validatedAction.schedule },
          ],
          createdAt: today,
        })
        .returning();
      revalidatePath("/");
      return { goal, habit };
    }
    const [task] = await db
      .insert(tasks)
      .values({
        userId,
        title: validatedAction.title,
        tags,
        effort: validatedAction.effort,
        dueDate: validatedAction.dueDate,
        createdAt: today,
      })
      .returning();
    revalidatePath("/");
    return { goal, task };
  } catch (error) {
    await db
      .delete(goals)
      .where(and(eq(goals.id, goal.id), eq(goals.userId, userId)))
      .catch(() => undefined);
    throw error;
  }
}
