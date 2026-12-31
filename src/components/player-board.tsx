"use client";

// The dashboard. Server-renders scores; client handles interaction.
// Every action is a Server Action from src/app/actions.ts — the client
// never touches the DB or supplies ownership. When a SyncProvider wraps
// the page (offline queue #7), habit/task mutations enqueue there instead
// of calling Server Actions directly; pending entries overlay the board
// immediately so offline edits — including toggling again — stay visible.

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import {
  Check,
  Flame,
  Minus,
  Moon,
  Plus,
  RotateCcw,
  Target,
} from "lucide-react";
import {
  completeTaskAction,
  createHabit,
  createTask,
  reopenTaskAction,
  setOccurrence,
  setRest,
  updateProfile,
} from "@/app/actions";
import { GoalManager } from "@/components/goal-manager";
import { HabitEditor } from "@/components/habit-editor";
import { LevelUpAnnouncement } from "@/components/level-up-announcement";
import { useSync } from "@/components/sync-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  isScheduledOn,
  scheduleForDay,
  targetCountForSchedule,
  weekStartDayKey,
  type Campaign,
  type Effort,
  type Goal,
  type Habit,
  type Occurrence,
  type Schedule,
} from "@/lib/engine";
import { addDaysToDayKey } from "@/lib/local-time";
import { coalescedEntries } from "@/lib/offline-queue";
import type { ModeCopy, ModeId } from "@/lib/modes";
import { MODES, MODE_IDS } from "@/lib/modes";
import { cn } from "@/lib/utils";

export interface ScoredGoalView {
  id: string;
  title: string;
  watchedTags: string[];
  targetDate: string | null;
  achievedAt: string | null;
  score: number | null;
  met: number;
  total: number;
  restartRecommended: boolean;
  paceStatus: "ahead" | "on-pace" | "behind" | null;
  metric?: Goal["metric"];
  campaignId?: string;
}

export interface TaskView {
  id: string;
  title: string;
  tags: string[];
  effort: Effort;
  dueDate: string | null;
  completedAt: string | null;
}

export interface PlayerBoardProps {
  mode: ModeCopy;
  modeId: ModeId;
  theme: "system" | "light" | "dark";
  signedIn: boolean;
  timezone: string;
  displayName: string;
  playerId: string | null;
  weekStart: 0 | 1;
  campaigns: Campaign[];
  goals: ScoredGoalView[];
  /** Full engine habits, including archived ones (history stays visible). */
  habits: Habit[];
  tasks: TaskView[];
  occurrences: Occurrence[];
  level: number;
  xpIntoLevel: number;
  xpForNext: number;
  windowDays: number;
  todayKey: string;
}

function occurrenceStatus(
  isRest: boolean,
  metCount: number | null,
  targetCount: number,
): Occurrence["status"] {
  if (isRest) return "rest";
  if (metCount === 0) return "missed";
  if (metCount !== null && metCount >= targetCount) return "met";
  return "partial";
}

export function PlayerBoard(props: PlayerBoardProps) {
  const {
    mode,
    modeId,
    signedIn,
    goals,
    campaigns,
    habits,
    tasks,
    occurrences,
    todayKey,
    playerId,
  } = props;
  const [, startTransition] = useTransition();
  const sync = useSync();
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newHabitTitle, setNewHabitTitle] = useState("");
  // Creation guards: a synchronous ref blocks double submission (Enter key
  // can re-fire submit while the button is still enabling), submitting
  // state disables the button, and failures surface instead of vanishing.
  const habitSubmitRef = useRef(false);
  const [habitSubmitting, setHabitSubmitting] = useState(false);
  const [habitCreateError, setHabitCreateError] = useState<string | null>(null);
  const taskSubmitRef = useRef(false);
  const [taskSubmitting, setTaskSubmitting] = useState(false);
  const [taskCreateError, setTaskCreateError] = useState<string | null>(null);
  // Board-owned archive confirmation survives HabitEditor unmounting when
  // revalidated server props remove the archived habit from editableHabits.
  const [archivedNotice, setArchivedNotice] = useState<{
    seq: number;
    text: string;
  } | null>(null);
  const archivedNoticeRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (archivedNotice !== null) archivedNoticeRef.current?.focus();
  }, [archivedNotice]);
  // Pending offline edits (latest per target) overlay the server
  // occurrences, so a queued edit stays reflected and a second click
  // correctly toggles from the reflected value. The page always wraps
  // the board in SyncProvider, so this overlay is the only client-side
  // reflection mechanism — no separate optimistic/fallback state.
  const pendingEntries = sync?.pendingEntries;
  const pendingWinners = useMemo(
    () => (pendingEntries ? coalescedEntries(pendingEntries) : []),
    [pendingEntries],
  );

  const effectiveOccs = useMemo(() => {
    let result = occurrences;
    for (const entry of pendingWinners) {
      const action = entry.action;
      if (action.kind !== "set-occurrence" && action.kind !== "set-rest") {
        continue;
      }
      const habit = habits.find((h) => h.id === action.habitId);
      if (!habit) continue;
      const existing = result.find(
        (o) => o.habitId === action.habitId && o.date === action.date,
      );
      const targetCount =
        existing?.targetCount && existing.targetCount > 0
          ? existing.targetCount
          : targetCountForSchedule(scheduleForDay(habit, action.date)) || 1;
      const isRest = action.kind === "set-rest";
      const metCount = isRest ? null : action.metCount;
      const next: Occurrence = {
        id: existing?.id ?? `pending-${action.habitId}-${action.date}`,
        habitId: action.habitId,
        date: action.date,
        metCount,
        targetCount,
        isRest,
        status: occurrenceStatus(isRest, metCount, targetCount),
        xpAwarded: existing?.xpAwarded ?? false,
      };
      result = existing
        ? result.map((o) => (o === existing ? next : o))
        : [...result, next];
    }
    return result;
  }, [habits, occurrences, pendingWinners]);

  const todaysHabits = useMemo(() => {
    return habits
      .filter((habit) => isScheduledOn(habit, todayKey))
      .map((habit) => {
        const occ = effectiveOccs.find(
          (o) => o.habitId === habit.id && o.date === todayKey,
        );
        return { habit, occ: occ ?? null };
      });
  }, [effectiveOccs, habits, todayKey]);

  // Weekly quotas aggregate logged counts from days on a times-per-week
  // schedule in the profile week; today's entry is only today's logged count.
  const weekProgressByHabit = useMemo(() => {
    const weekStartKey = weekStartDayKey(todayKey, props.weekStart);
    const weekEndKey = addDaysToDayKey(weekStartKey, 6);
    const totals = new Map<
      string,
      { habit: Habit; count: number; sum: number }
    >();
    for (const habit of habits) {
      if (!isScheduledOn(habit, todayKey)) continue;
      const schedule = scheduleForDay(habit, todayKey);
      if (schedule.kind === "times-per-week") {
        totals.set(habit.id, { habit, count: schedule.count, sum: 0 });
      }
    }
    for (const o of effectiveOccs) {
      if (o.isRest || o.date < weekStartKey || o.date > weekEndKey) continue;
      const entry = totals.get(o.habitId);
      if (!entry) continue;
      const { habit } = entry;
      if (
        isScheduledOn(habit, o.date) &&
        scheduleForDay(habit, o.date).kind === "times-per-week"
      ) {
        entry.sum += Math.max(o.metCount ?? 0, 0);
      }
    }
    const result = new Map<string, number>();
    for (const [id, { count, sum }] of totals) {
      result.set(id, Math.min(sum, count));
    }
    return result;
  }, [effectiveOccs, habits, todayKey, props.weekStart]);

  // Non-archived habits stay editable even when not scheduled today.
  const editableHabits = habits.filter((habit) => {
    const archivedDay = habit.archivedAt?.slice(0, 10);
    return !archivedDay || archivedDay > todayKey;
  });

  const effectiveTasks = useMemo(() => {
    const pendingByTask = new Map(
      pendingWinners
        .filter(
          (e) =>
            e.action.kind === "complete-task" ||
            e.action.kind === "reopen-task",
        )
        .map((e) => [
          e.action.kind === "complete-task" || e.action.kind === "reopen-task"
            ? e.action.taskId
            : "",
          e,
        ]),
    );
    return tasks.map((task) => {
      let completedAt = task.completedAt;
      const pending = pendingByTask.get(task.id);
      if (pending) {
        completedAt =
          pending.action.kind === "complete-task"
            ? (task.completedAt ?? pending.queuedAt)
            : null;
      }
      return completedAt === task.completedAt ? task : { ...task, completedAt };
    });
  }, [pendingWinners, tasks]);

  const openTasks = effectiveTasks.filter((t) => t.completedAt === null);
  const doneTasks = effectiveTasks.filter((t) => t.completedAt !== null);

  function applyCount(habit: Habit, nextCount: number): void {
    startTransition(async () => {
      if (sync) {
        sync.enqueueAction({
          kind: "set-occurrence",
          habitId: habit.id,
          date: todayKey,
          metCount: nextCount,
        });
      } else {
        await setOccurrence({
          habitId: habit.id,
          date: todayKey,
          metCount: nextCount,
        });
      }
    });
  }

  function applyRest(habit: Habit): void {
    startTransition(async () => {
      if (sync) {
        sync.enqueueAction({
          kind: "set-rest",
          habitId: habit.id,
          date: todayKey,
        });
      } else {
        await setRest({ habitId: habit.id, date: todayKey });
      }
    });
  }

  function completeTask(task: TaskView): void {
    startTransition(async () => {
      if (sync) {
        sync.enqueueAction({ kind: "complete-task", taskId: task.id });
      } else {
        await completeTaskAction({ taskId: task.id });
      }
    });
  }

  function reopenTask(task: TaskView): void {
    startTransition(async () => {
      if (sync) {
        sync.enqueueAction({ kind: "reopen-task", taskId: task.id });
      } else {
        await reopenTaskAction({ taskId: task.id });
      }
    });
  }

  if (!signedIn) {
    return (
      <main className="mx-auto flex min-h-svh max-w-2xl flex-col justify-center gap-6 px-6 py-16">
        <header className="space-y-2">
          <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
            HabiquesT
          </p>
          <h1 className="text-4xl font-bold tracking-tight">
            Habits with Momentum.
          </h1>
          <p className="text-muted-foreground">{mode.tagline}</p>
        </header>
        <p className="text-sm text-muted-foreground">
          A gamified habit, task, and goal tracker. Your rolling 7-day Momentum
          rises when you follow your plan — and recovers naturally when life
          happens. No damage, no shaming, permanent XP. Your data is visible
          only to you.
        </p>
        <div className="rounded-xl border bg-card p-4 text-sm">
          <p className="font-medium">
            Original worlds. Not medical advice. Private by default.
          </p>
          <p className="mt-1 text-muted-foreground">
            All names and characters are original — not affiliated with any game
            or anime.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link
            href="/auth/sign-in"
            className="text-primary underline underline-offset-4"
          >
            Sign in to begin your {mode.campaign.toLowerCase()}
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main
      data-mode={modeId}
      className="mx-auto w-full max-w-5xl px-4 pb-24 sm:px-6"
    >
      {/* Header: identity, level, mode */}
      <header className="flex flex-col gap-4 py-8 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
            {mode.label}
          </p>
          <h1 className="text-3xl font-bold tracking-tight">
            {mode.player} {props.displayName}
          </h1>
          <p className="text-sm text-muted-foreground">{mode.tagline}</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="rounded-lg border bg-card px-3 py-2 text-sm">
            <span className="font-semibold">
              {mode.level} {props.level}
            </span>
            <span className="ml-2 text-muted-foreground">
              {props.xpIntoLevel}/{props.xpForNext} XP
            </span>
            <div
              aria-hidden
              className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{
                  width: `${Math.min(100, (props.xpIntoLevel / Math.max(1, props.xpForNext)) * 100)}%`,
                }}
              />
            </div>
          </div>
        </div>
      </header>

      <LevelUpAnnouncement
        playerId={playerId}
        level={props.level}
        mode={mode}
      />

      {/* Mode switcher — presentation only, progress persists (ADR: modes) */}
      <section aria-label="Fantasy mode" className="mb-6 flex flex-wrap gap-2">
        {MODE_IDS.map((id) => (
          <Button
            key={id}
            variant={id === modeId ? "default" : "outline"}
            size="sm"
            onPress={() =>
              startTransition(async () => {
                await updateProfile({ mode: id });
              })
            }
          >
            {MODES[id].label}
          </Button>
        ))}
      </section>

      {/* Goals + campaigns — owned by GoalManager (creation included) */}
      <GoalManager
        goals={goals}
        campaigns={campaigns}
        todayKey={todayKey}
        mode={mode}
      />

      {/* Today's habits — scheduled today only (archived/unscheduled excluded) */}
      <section aria-labelledby="habits-h" className="mb-10">
        <h2 id="habits-h" className="mb-3 text-lg font-semibold">
          Today&apos;s plan
        </h2>
        {todaysHabits.length === 0 ? (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
            {habits.length === 0
              ? "No habits yet. Add one below — daily, weekdays, times per week, or times per day."
              : "No habits are scheduled for today. You can still edit them below."}
          </p>
        ) : (
          <ul className="grid gap-2">
            {todaysHabits.map(({ habit, occ }) => {
              const met = occ?.metCount ?? 0;
              const rest = occ?.isRest ?? false;
              const schedule = scheduleForDay(habit, todayKey);
              const targetCount =
                occ?.targetCount && occ.targetCount > 0
                  ? occ.targetCount
                  : targetCountForSchedule(schedule) || 1;
              // Weekly quotas aggregate logged counts from days on a
              // times-per-week schedule in the profile week; today's entry
              // is only today's logged count.
              const isWeekly = schedule.kind === "times-per-week";
              const weekProgress = weekProgressByHabit.get(habit.id) ?? 0;
              return (
                <li
                  key={habit.id}
                  className="flex items-center gap-3 rounded-xl border bg-card p-3"
                >
                  {targetCount > 1 ? (
                    rest ? (
                      <span className="flex items-center gap-2">
                        <span className="text-sm text-muted-foreground">
                          Rest
                        </span>
                        <Button
                          aria-label={`Undo rest for ${habit.title}`}
                          variant="outline"
                          size="sm"
                          onPress={() => applyCount(habit, 0)}
                        >
                          Undo rest
                        </Button>
                      </span>
                    ) : (
                      <span className="flex items-center gap-1">
                        <Button
                          aria-label={
                            isWeekly
                              ? `Decrease ${habit.title} count today`
                              : `Decrease ${habit.title} count`
                          }
                          variant="outline"
                          size="icon-sm"
                          isDisabled={met <= 0}
                          onPress={() => applyCount(habit, met - 1)}
                        >
                          <Minus aria-hidden className="size-3.5" />
                        </Button>
                        <span className="min-w-11 text-center text-sm tabular-nums">
                          {isWeekly
                            ? `${met} today`
                            : `${met} of ${targetCount}`}
                        </span>
                        <Button
                          aria-label={
                            isWeekly
                              ? `Increase ${habit.title} count today`
                              : `Increase ${habit.title} count`
                          }
                          variant="outline"
                          size="icon-sm"
                          isDisabled={met >= targetCount}
                          onPress={() => applyCount(habit, met + 1)}
                        >
                          <Plus aria-hidden className="size-3.5" />
                        </Button>
                      </span>
                    )
                  ) : (
                    <Button
                      aria-label={
                        rest
                          ? `${habit.title} — undo rest`
                          : met > 0
                            ? `${habit.title} — undo`
                            : `${habit.title} — mark done`
                      }
                      variant={met > 0 ? "default" : "outline"}
                      size="icon"
                      onPress={() => applyCount(habit, rest || met > 0 ? 0 : 1)}
                    >
                      <Check aria-hidden className="size-4" />
                    </Button>
                  )}
                  <div className="min-w-0 flex-1">
                    <p
                      className={cn(
                        "truncate text-sm font-medium",
                        met > 0 && "text-primary",
                      )}
                    >
                      {habit.title}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {habit.tags.map((t) => `#${t}`).join(" ")} ·{" "}
                      {describeSchedule(schedule)}
                    </p>
                    {isWeekly ? (
                      <p className="text-xs text-muted-foreground">
                        {weekProgress} of {schedule.count} this week
                      </p>
                    ) : null}
                  </div>
                  <Button
                    aria-label={`Mark ${habit.title} as rest today`}
                    variant="ghost"
                    size="icon-sm"
                    onPress={() => applyRest(habit)}
                  >
                    <Moon aria-hidden className="size-3.5" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <form
          className="mt-3 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (habitSubmitRef.current) return;
            const tags =
              newHabitTitle.match(/#(\S+)/g)?.map((t) => t.slice(1)) ?? [];
            const title = newHabitTitle.replace(/\s*#\S+/g, "").trim();
            if (!title) {
              setHabitCreateError("Give the habit a title before adding it.");
              return;
            }
            habitSubmitRef.current = true;
            setHabitSubmitting(true);
            setHabitCreateError(null);
            startTransition(async () => {
              try {
                await createHabit({
                  title,
                  tags: tags.length ? tags : ["general"],
                  effort: "medium",
                  schedule: { kind: "daily" },
                });
                setNewHabitTitle("");
              } catch (error) {
                setHabitCreateError(
                  error instanceof Error && error.message
                    ? error.message
                    : "Could not create the habit. Try again.",
                );
              } finally {
                habitSubmitRef.current = false;
                setHabitSubmitting(false);
              }
            });
          }}
        >
          <label htmlFor="new-habit" className="sr-only">
            New habit title (add #tags inline)
          </label>
          <input
            id="new-habit"
            value={newHabitTitle}
            onChange={(e) => setNewHabitTitle(e.target.value)}
            placeholder="Morning stretch #fitness"
            className="h-8 min-w-0 flex-1 rounded-lg border bg-input/30 px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <button
            type="submit"
            disabled={habitSubmitting || !newHabitTitle.trim()}
            className={buttonVariants({ size: "sm" })}
          >
            <Plus aria-hidden className="size-3.5" /> Add habit
          </button>
          {habitCreateError ? (
            <p role="alert" className="basis-full text-sm text-destructive">
              {habitCreateError}
            </p>
          ) : null}
        </form>
      </section>

      {/* Habit editors — every non-archived habit, scheduled today or not */}
      {editableHabits.length > 0 || archivedNotice !== null ? (
        <section aria-labelledby="habit-editors-h" className="mb-10">
          <h2 id="habit-editors-h" className="mb-3 text-lg font-semibold">
            Habits
          </h2>
          {archivedNotice !== null ? (
            <p
              ref={archivedNoticeRef}
              tabIndex={-1}
              role="status"
              className="mb-3 text-sm outline-none"
            >
              {archivedNotice.text}
            </p>
          ) : null}
          <ul className="grid gap-2">
            {editableHabits.map((habit) => (
              <li key={habit.id}>
                <HabitEditor
                  habit={habit}
                  onArchived={(title) =>
                    setArchivedNotice((prev) => ({
                      seq: (prev?.seq ?? 0) + 1,
                      text:
                        title +
                        " archived. Its history stays in Momentum and the calendar.",
                    }))
                  }
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Tasks */}
      <section aria-labelledby="tasks-h">
        <h2 id="tasks-h" className="mb-3 text-lg font-semibold">
          Tasks
        </h2>
        {openTasks.length === 0 && doneTasks.length === 0 ? (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
            Tasks are one-off work with tags. Completing them boosts matching
            goals; overdue never penalizes.
          </p>
        ) : (
          <ul className="grid gap-2">
            {openTasks.map((task) => (
              <li
                key={task.id}
                className="flex items-center gap-3 rounded-xl border bg-card p-3"
              >
                <Button
                  aria-label={`Complete ${task.title}`}
                  variant="outline"
                  size="icon"
                  onPress={() => completeTask(task)}
                >
                  <Check aria-hidden className="size-4" />
                </Button>
                <p className="min-w-0 flex-1 truncate text-sm">{task.title}</p>
                {task.dueDate ? (
                  <span className="text-xs text-muted-foreground">
                    due {task.dueDate}
                  </span>
                ) : null}
              </li>
            ))}
            {doneTasks.map((task) => (
              <li
                key={task.id}
                className="flex items-center gap-3 rounded-xl border bg-card p-3 opacity-60"
              >
                <Button
                  aria-label={`Reopen ${task.title}`}
                  variant="ghost"
                  size="icon-sm"
                  onPress={() => reopenTask(task)}
                >
                  <RotateCcw aria-hidden className="size-3.5" />
                </Button>
                <p className="min-w-0 flex-1 truncate text-sm line-through">
                  {task.title}
                </p>
                <Flame aria-hidden className="size-3.5 text-primary" />
              </li>
            ))}
          </ul>
        )}
        <form
          className="mt-3 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (taskSubmitRef.current) return;
            const tags =
              newTaskTitle.match(/#(\S+)/g)?.map((t) => t.slice(1)) ?? [];
            const title = newTaskTitle.replace(/\s*#\S+/g, "").trim();
            if (!title) {
              setTaskCreateError("Give the task a title before adding it.");
              return;
            }
            taskSubmitRef.current = true;
            setTaskSubmitting(true);
            setTaskCreateError(null);
            startTransition(async () => {
              try {
                await createTask({
                  title,
                  tags: tags.length ? tags : ["general"],
                  effort: "small",
                  dueDate: null,
                });
                setNewTaskTitle("");
              } catch (error) {
                setTaskCreateError(
                  error instanceof Error && error.message
                    ? error.message
                    : "Could not create the task. Try again.",
                );
              } finally {
                taskSubmitRef.current = false;
                setTaskSubmitting(false);
              }
            });
          }}
        >
          <label htmlFor="new-task" className="sr-only">
            New task title (add #tags inline)
          </label>
          <input
            id="new-task"
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
            placeholder="Book race entry #fitness"
            className="h-8 min-w-0 flex-1 rounded-lg border bg-input/30 px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <button
            type="submit"
            disabled={taskSubmitting || !newTaskTitle.trim()}
            className={buttonVariants({ size: "sm" })}
          >
            <Target aria-hidden className="size-3.5" /> Add task
          </button>
          {taskCreateError ? (
            <p role="alert" className="basis-full text-sm text-destructive">
              {taskCreateError}
            </p>
          ) : null}
        </form>
      </section>
    </main>
  );
}

/** Human schedule text — mirrors engine.Schedule for the day shown. */
function describeSchedule(schedule: Schedule): string {
  if (schedule.kind === "daily") return "daily";
  if (schedule.kind === "times-per-day") return `${schedule.count}× a day`;
  if (schedule.kind === "times-per-week") return `${schedule.count}× a week`;
  const days = schedule.days
    .map((d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d])
    .join(" ");
  return days;
}
