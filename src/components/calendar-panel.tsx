"use client";

// Calendar review panel (ADR: review and correct days). Shows the last
// 28 days per habit as a heatmap — the non-punitive trend layer — and lets
// the player correct today plus the previous two closed days. Older days
// lock. Archived habits keep their history rows but generate no new
// scheduled days or edits from their archive day on. When a SyncProvider
// wraps the page, edits enqueue offline and pending entries overlay the
// grid immediately (including toggling again before reconnect).
import { useMemo, useState, useTransition } from "react";
import { Check, Minus, Moon, Plus } from "lucide-react";

import { setOccurrence, setRest } from "@/app/actions";
import { useSync } from "@/components/sync-provider";
import { Button } from "@/components/ui/button";
import { addDaysToDayKey, correctionWindowDates } from "@/lib/local-time";
import {
  isScheduledOn,
  scheduleForDay,
  targetCountForSchedule,
  weekStartDayKey,
  type Habit,
  type Occurrence,
} from "@/lib/engine";
import { coalescedEntries } from "@/lib/offline-queue";
import { cn } from "@/lib/utils";

export interface CalendarPanelProps {
  /** Full engine habits, including archived ones (history stays visible). */
  habits: Habit[];
  occurrences: Occurrence[];
  timezone: string;
  /** Day keys present in the visible grid — server computes with today's date. */
  dayKeys: string[];
  todayKey: string;
  /** Profile week start for weekly aggregation (defaults to Monday). */
  weekStart?: 0 | 1;
}

interface OccurrenceOverlay {
  metCount: number | null;
  isRest: boolean;
  targetCount: number;
}

export function CalendarPanel({
  habits,
  occurrences,
  timezone,
  dayKeys,
  todayKey,
  weekStart = 1,
}: CalendarPanelProps) {
  const [, startTransition] = useTransition();
  const sync = useSync();
  const [selectedDay, setSelectedDay] = useState<string>(todayKey);
  // Reflection comes solely from pending SyncProvider entries overlaid on
  // server occurrences (the page always wraps in SyncProvider) — no
  // separate local override state for unwrapped rendering.

  // Editable = today + previous two closed days, in the player's timezone.
  const editableDays = useMemo(
    () => new Set(correctionWindowDates(new Date(), timezone)),
    [timezone],
  );

  const pendingEntries = sync?.pendingEntries;
  const pendingWinners = useMemo(
    () => (pendingEntries ? coalescedEntries(pendingEntries) : []),
    [pendingEntries],
  );

  const occByHabitAndDate = useMemo(() => {
    const map = new Map<string, Occurrence>();
    for (const o of occurrences) map.set(`${o.habitId}:${o.date}`, o);

    const applyOverlay = (
      habitId: string,
      date: string,
      overlay: OccurrenceOverlay,
    ) => {
      const key = `${habitId}:${date}`;
      const existing = map.get(key);
      map.set(key, {
        id: existing?.id ?? `overlay-${habitId}-${date}`,
        habitId,
        date,
        metCount: overlay.isRest ? null : overlay.metCount,
        targetCount: overlay.targetCount,
        isRest: overlay.isRest,
        status: overlay.isRest
          ? "rest"
          : overlay.metCount === 0
            ? "missed"
            : overlay.metCount !== null &&
                overlay.metCount >= overlay.targetCount
              ? "met"
              : "partial",
        xpAwarded: existing?.xpAwarded ?? false,
      });
    };

    // Pending offline writes overlay — they are the player's latest word.
    for (const entry of pendingWinners) {
      const action = entry.action;
      if (action.kind !== "set-occurrence" && action.kind !== "set-rest") {
        continue;
      }
      const habit = habits.find((h) => h.id === action.habitId);
      if (!habit) continue;
      const existing = map.get(`${action.habitId}:${action.date}`);
      const targetCount =
        existing?.targetCount && existing.targetCount > 0
          ? existing.targetCount
          : targetCountForSchedule(scheduleForDay(habit, action.date)) || 1;
      applyOverlay(action.habitId, action.date, {
        metCount: action.kind === "set-rest" ? null : action.metCount,
        isRest: action.kind === "set-rest",
        targetCount,
      });
    }
    return map;
  }, [habits, occurrences, pendingWinners]);

  // Day detail lists only habits scheduled that day: archived habits drop
  // out from `archivedAt` on (engine), unscheduled weekdays never appear.
  const selectedOccs = habits
    .filter((habit) => isScheduledOn(habit, selectedDay))
    .map((habit) => ({
      habit,
      occ: occByHabitAndDate.get(`${habit.id}:${selectedDay}`) ?? null,
    }));

  // Weekly quotas aggregate logged counts on times-per-week days in the
  // profile week containing selectedDay (single pass over occurrences).
  const weekProgressByHabit = useMemo(() => {
    const weekStartKey = weekStartDayKey(selectedDay, weekStart);
    const weekEndKey = addDaysToDayKey(weekStartKey, 6);
    const totals = new Map<
      string,
      { habit: Habit; count: number; sum: number }
    >();
    for (const habit of habits) {
      if (!isScheduledOn(habit, selectedDay)) continue;
      const schedule = scheduleForDay(habit, selectedDay);
      if (schedule.kind === "times-per-week") {
        totals.set(habit.id, { habit, count: schedule.count, sum: 0 });
      }
    }
    for (const o of occByHabitAndDate.values()) {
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
  }, [occByHabitAndDate, habits, selectedDay, weekStart]);

  if (habits.length === 0) return null;

  const editable = editableDays.has(selectedDay);
  const isCurrentWeek =
    weekStartDayKey(selectedDay, weekStart) ===
    weekStartDayKey(todayKey, weekStart);

  function applyCount(habit: Habit, nextCount: number) {
    startTransition(async () => {
      if (sync) {
        sync.enqueueAction({
          kind: "set-occurrence",
          habitId: habit.id,
          date: selectedDay,
          metCount: nextCount,
        });
      } else {
        await setOccurrence({
          habitId: habit.id,
          date: selectedDay,
          metCount: nextCount,
        });
      }
    });
  }

  function applyRest(habit: Habit) {
    startTransition(async () => {
      if (sync) {
        sync.enqueueAction({
          kind: "set-rest",
          habitId: habit.id,
          date: selectedDay,
        });
      } else {
        await setRest({ habitId: habit.id, date: selectedDay });
      }
    });
  }

  return (
    <section aria-labelledby="calendar-h" className="mb-10">
      <h2 id="calendar-h" className="mb-3 text-lg font-semibold">
        Last 28 days
      </h2>

      {/*
        Heatmap — the 28-day non-punitive trend (ADR: momentum horizon).
        Cells are visual only (aria-hidden spans): 28 days × habits of
        buttons would bury keyboard and screen-reader users. Statuses live
        in the read-only per-habit history details below, and recent days
        are chosen with the day picker in the detail panel.
      */}
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-y-1 text-xs">
          <caption className="sr-only">
            Habit adherence over the last {dayKeys.length} days. Green: met.
            Amber: partial. Red: missed. Blue: rest day. Text statuses are in
            the history details below; use the day picker to correct a recent
            day.
          </caption>
          <thead>
            <tr>
              <th
                scope="col"
                className="w-40 min-w-32 text-left font-medium text-muted-foreground"
              >
                Habit
              </th>
              <th scope="colgroup" className="sr-only">
                Last 28 days
              </th>
            </tr>
          </thead>
          <tbody>
            {habits.map((habit) => (
              <tr key={habit.id}>
                <th
                  scope="row"
                  className="max-w-40 truncate pr-3 text-left font-normal"
                >
                  {habit.title}
                </th>
                <td>
                  <div className="flex gap-0.5" aria-hidden="true">
                    {dayKeys.map((dayKey) => {
                      const occ =
                        occByHabitAndDate.get(`${habit.id}:${dayKey}`) ?? null;
                      const state = cellState(habit, occ, dayKey, todayKey);
                      const isToday = dayKey === todayKey;
                      return (
                        <span
                          key={dayKey}
                          className={cn(
                            "size-3.5 shrink-0 rounded-[4px] border border-transparent",
                            state.className,
                            isToday && "ring-2 ring-ring/60",
                          )}
                        />
                      );
                    })}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Read-only history: one keyboard/SR-friendly detail per habit. */}
      <div className="mt-3 space-y-1">
        {habits.map((habit) => (
          <details
            key={habit.id}
            className="rounded-lg border bg-card px-3 py-2 text-xs"
          >
            <summary className="cursor-pointer font-medium">
              {habit.title} — last {dayKeys.length} days
            </summary>
            <ul className="mt-2 grid gap-1 text-muted-foreground">
              {dayKeys.map((dayKey) => {
                const occ =
                  occByHabitAndDate.get(`${habit.id}:${dayKey}`) ?? null;
                const state = cellState(habit, occ, dayKey, todayKey);
                return (
                  <li key={dayKey}>
                    {dayKey}: {state.label || "not scheduled"}
                  </li>
                );
              })}
            </ul>
          </details>
        ))}
      </div>

      {/* Day detail + correction */}
      <div className="mt-4 rounded-xl border bg-card p-4">
        <p className="mb-2 text-sm font-medium">
          {selectedDay === todayKey ? "Today" : selectedDay}
          {!editable ? " — locked" : ""}
        </p>
        <div
          role="group"
          aria-label="Choose day to review"
          className="mb-3 flex flex-wrap gap-2"
        >
          {[
            todayKey,
            addDaysToDayKey(todayKey, -1),
            addDaysToDayKey(todayKey, -2),
          ]
            .filter((day) => editableDays.has(day))
            .map((day) => (
              <Button
                key={day}
                variant={day === selectedDay ? "default" : "outline"}
                size="sm"
                aria-pressed={day === selectedDay}
                onPress={() => setSelectedDay(day)}
              >
                {day === todayKey ? "Today" : day}
              </Button>
            ))}
        </div>
        <ul className="grid gap-2">
          {selectedOccs.map(({ habit, occ }) => {
            const met = occ?.metCount ?? 0;
            const rest = occ?.isRest ?? false;
            const schedule = scheduleForDay(habit, selectedDay);
            const targetCount =
              occ?.targetCount && occ.targetCount > 0
                ? occ.targetCount
                : targetCountForSchedule(schedule) || 1;
            const isWeekly = schedule.kind === "times-per-week";
            const weekProgress = weekProgressByHabit.get(habit.id) ?? 0;
            return (
              <li key={habit.id} className="flex items-center gap-3 text-sm">
                <span className="min-w-0 flex-1 truncate">{habit.title}</span>
                <span
                  className={cn(
                    "text-xs",
                    rest && "text-primary",
                    !rest && met > 0 && "text-primary",
                    !isWeekly &&
                      !rest &&
                      occ &&
                      met === 0 &&
                      "text-destructive",
                    !occ && "text-muted-foreground",
                  )}
                >
                  {rest
                    ? "Rest"
                    : isWeekly
                      ? met > 0
                        ? `Logged ${met}`
                        : "No entry"
                      : occ
                        ? met > 0
                          ? "Done"
                          : "Missed"
                        : "—"}
                </span>
                {isWeekly ? (
                  <span className="text-xs text-muted-foreground">
                    {`${weekProgress} of ${schedule.count} ${
                      isCurrentWeek ? "this week" : "that week"
                    }`}
                  </span>
                ) : null}
                {editable ? (
                  <span className="flex items-center gap-1">
                    {targetCount > 1 ? (
                      rest ? (
                        <Button
                          aria-label={`Undo rest for ${habit.title} on ${selectedDay}`}
                          variant="outline"
                          size="xs"
                          onPress={() => applyCount(habit, 0)}
                        >
                          Undo rest
                        </Button>
                      ) : (
                        <>
                          <Button
                            aria-label={`Decrease ${habit.title} count on ${selectedDay}`}
                            variant="ghost"
                            size="icon-sm"
                            isDisabled={met <= 0}
                            onPress={() => applyCount(habit, met - 1)}
                          >
                            <Minus aria-hidden className="size-3.5" />
                          </Button>
                          <span className="min-w-11 text-center text-xs tabular-nums">
                            {isWeekly
                              ? `${met} logged`
                              : `${met} of ${targetCount}`}
                          </span>
                          <Button
                            aria-label={`Increase ${habit.title} count on ${selectedDay}`}
                            variant="ghost"
                            size="icon-sm"
                            isDisabled={met >= targetCount}
                            onPress={() => applyCount(habit, met + 1)}
                          >
                            <Plus aria-hidden className="size-3.5" />
                          </Button>
                        </>
                      )
                    ) : (
                      <Button
                        aria-label={
                          rest
                            ? `Undo rest for ${habit.title} on ${selectedDay}`
                            : `${met > 0 ? "Undo" : "Mark"} ${habit.title} on ${selectedDay}`
                        }
                        variant="ghost"
                        size="icon-sm"
                        onPress={() =>
                          applyCount(habit, rest || met > 0 ? 0 : 1)
                        }
                      >
                        <Check aria-hidden className="size-4" />
                      </Button>
                    )}
                    <Button
                      aria-label={`Mark ${habit.title} as rest on ${selectedDay}`}
                      variant="ghost"
                      size="icon-sm"
                      onPress={() => applyRest(habit)}
                    >
                      <Moon aria-hidden className="size-3.5" />
                    </Button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
        {!editable ? (
          <p className="mt-3 text-xs text-muted-foreground">
            History locks after two days — the score is honest about what
            actually happened.
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** Heatmap cell styling per occurrence state. */
function cellState(
  habit: Habit,
  occ: Occurrence | null,
  dayKey: string,
  todayKey: string,
): { className: string; label: string } {
  if (dayKey > todayKey) return { className: "bg-muted/40", label: "" };
  // Archived habits generate nothing from their archive day on.
  const archivedDay = habit.archivedAt?.slice(0, 10);
  if (archivedDay && dayKey >= archivedDay) {
    return { className: "bg-muted/40", label: "not scheduled" };
  }
  // Weekly quotas are not daily commitments: an empty day is simply no
  // entry logged, and a positive entry is a logged count — never a red
  // daily miss or a partial daily quota.
  if (scheduleForDay(habit, dayKey).kind === "times-per-week") {
    if (occ?.isRest) return { className: "bg-primary/30", label: "rest day" };
    if (occ && occ.metCount !== null && occ.metCount > 0) {
      return { className: "bg-primary/70", label: `logged ${occ.metCount}` };
    }
    if (!isScheduledOn(habit, dayKey)) {
      return { className: "bg-muted", label: "not scheduled" };
    }
    return { className: "bg-muted", label: "no entry" };
  }
  if (!occ) {
    // A scheduled day that closed with no entry is a miss, not a gap;
    // only genuinely unscheduled days read "not scheduled".
    if (isScheduledOn(habit, dayKey)) {
      return dayKey < todayKey
        ? { className: "bg-destructive/60", label: "missed" }
        : { className: "bg-muted/60", label: "pending today" };
    }
    return { className: "bg-muted", label: "not scheduled" };
  }
  if (occ.isRest) return { className: "bg-primary/30", label: "rest day" };
  if (occ.metCount === null)
    return dayKey < todayKey
      ? { className: "bg-destructive/60", label: "missed" }
      : {
          className: "bg-muted/60",
          label: "pending today",
        };
  if (occ.metCount === 0)
    return { className: "bg-destructive/60", label: "missed" };
  if (occ.metCount >= occ.targetCount)
    return { className: "bg-primary/70", label: "done" };
  return { className: "bg-primary/40", label: "partially done" };
}
