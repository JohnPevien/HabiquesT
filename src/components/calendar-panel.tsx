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
import { correctionWindowDates } from "@/lib/local-time";
import {
  isScheduledOn,
  scheduleForDay,
  targetCountForSchedule,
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

  if (habits.length === 0) return null;

  const editable = editableDays.has(selectedDay);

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

      {/* Heatmap — the 28-day non-punitive trend (ADR: momentum horizon) */}
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-y-1 text-xs">
          <caption className="sr-only">
            Habit adherence over the last 28 days. Green: met. Amber: partial.
            Red: missed. Blue: rest day. Select a recent day to correct it.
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
                  <div className="flex gap-0.5">
                    {dayKeys.map((dayKey) => {
                      const occ =
                        occByHabitAndDate.get(`${habit.id}:${dayKey}`) ?? null;
                      const state = cellState(habit, occ, dayKey, todayKey);
                      const cellEditable =
                        editableDays.has(dayKey) &&
                        isScheduledOn(habit, dayKey);
                      const isToday = dayKey === todayKey;
                      return (
                        <button
                          key={dayKey}
                          type="button"
                          aria-label={`${habit.title} — ${dayKey}${state.label ? `: ${state.label}` : ""}${cellEditable ? " (editable)" : ""}`}
                          onClick={() => cellEditable && setSelectedDay(dayKey)}
                          disabled={!cellEditable}
                          className={cn(
                            "size-3.5 shrink-0 rounded-[4px] border border-transparent outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                            state.className,
                            cellEditable && "cursor-pointer hover:scale-110",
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

      {/* Day detail + correction */}
      <div className="mt-4 rounded-xl border bg-card p-4">
        <p className="mb-2 text-sm font-medium">
          {selectedDay === todayKey ? "Today" : selectedDay}
          {!editable ? " — locked" : ""}
        </p>
        <ul className="grid gap-2">
          {selectedOccs.map(({ habit, occ }) => {
            const met = occ?.metCount ?? 0;
            const rest = occ?.isRest ?? false;
            const schedule = scheduleForDay(habit, selectedDay);
            const targetCount =
              occ?.targetCount && occ.targetCount > 0
                ? occ.targetCount
                : targetCountForSchedule(schedule) || 1;
            return (
              <li key={habit.id} className="flex items-center gap-3 text-sm">
                <span className="min-w-0 flex-1 truncate">{habit.title}</span>
                <span
                  className={cn(
                    "text-xs",
                    rest && "text-primary",
                    !rest && met > 0 && "text-primary",
                    !rest && occ && met === 0 && "text-destructive",
                    !occ && "text-muted-foreground",
                  )}
                >
                  {rest ? "Rest" : occ ? (met > 0 ? "Done" : "Missed") : "—"}
                </span>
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
                            {`${met} of ${targetCount}`}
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
