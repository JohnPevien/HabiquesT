"use client";

// Habit editing + archiving (backlog #8). The board renders one editor per
// non-archived habit — including habits not scheduled today — so every
// habit stays editable. Schedule changes apply forward only: the server
// records the new schedule with its effective-from day and past occurrences
// keep their original credit. Archiving removes the habit from the plan
// while its history stays in Momentum and the calendar.

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Archive, Pencil } from "lucide-react";

import { archiveHabit, updateHabit } from "@/app/actions";
import { Button } from "@/components/ui/button";
import {
  normalizeTag,
  type Effort,
  type Habit,
  type Schedule,
  type Weekday,
} from "@/lib/engine";
import { cn } from "@/lib/utils";

const WEEKDAYS: { value: Weekday; label: string; short: string }[] = [
  { value: 0, label: "Sunday", short: "Sun" },
  { value: 1, label: "Monday", short: "Mon" },
  { value: 2, label: "Tuesday", short: "Tue" },
  { value: 3, label: "Wednesday", short: "Wed" },
  { value: 4, label: "Thursday", short: "Thu" },
  { value: 5, label: "Friday", short: "Fri" },
  { value: 6, label: "Saturday", short: "Sat" },
];

type ScheduleKind = Schedule["kind"];

const INPUT_CLASS =
  "h-9 w-full rounded-lg border bg-input/30 px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

/** Tags from free text: split on commas/spaces, strip `#`, renormalize. */
function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of text.split(/[\s,]+/)) {
    const cleaned = raw.replace(/^#+/, "");
    if (!cleaned) continue;
    const tag = normalizeTag(cleaned);
    if (tag === null || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

function describeSchedule(schedule: Schedule): string {
  switch (schedule.kind) {
    case "daily":
      return "Daily";
    case "times-per-day":
      return `${schedule.count}× a day`;
    case "times-per-week":
      return `${schedule.count}× a week`;
    case "weekdays":
      return schedule.days
        .map((d) => WEEKDAYS.find((w) => w.value === d)?.short ?? String(d))
        .join(" ");
  }
}

function clampCount(value: string, min: number, max: number): number | null {
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) return null;
  return Math.min(max, Math.max(min, parsed));
}

export function HabitEditor({
  habit,
  onArchived,
}: {
  habit: Habit;
  onArchived?: (habitTitle: string) => void;
}) {
  const [, startTransition] = useTransition();
  const uid = useId().replace(/:/g, "");
  const [editing, setEditing] = useState(false);
  const [archived, setArchived] = useState(false);
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const archiveButtonRef = useRef<HTMLButtonElement>(null);
  const cancelArchiveRef = useRef<HTMLButtonElement>(null);
  const archivedStatusRef = useRef<HTMLParagraphElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState(habit.title);
  const [tagsText, setTagsText] = useState(habit.tags.join(", "));
  const [effort, setEffort] = useState<Effort>(habit.effort);
  const [scheduleKind, setScheduleKind] = useState<ScheduleKind>(
    habit.schedule.kind,
  );
  const [weekdays, setWeekdays] = useState<Weekday[]>(
    habit.schedule.kind === "weekdays"
      ? [...habit.schedule.days]
      : [1, 2, 3, 4, 5],
  );
  const [perDayCount, setPerDayCount] = useState(
    habit.schedule.kind === "times-per-day"
      ? String(habit.schedule.count)
      : "1",
  );
  const [perWeekCount, setPerWeekCount] = useState(
    habit.schedule.kind === "times-per-week"
      ? String(habit.schedule.count)
      : "1",
  );

  // Archive confirmation: focus Cancel on open so the safe action is the
  // default; after a confirmed archive, focus the status line (the editor
  // itself is about to leave the plan) so focus is never dropped.
  useEffect(() => {
    if (confirmingArchive) cancelArchiveRef.current?.focus();
  }, [confirmingArchive]);

  useEffect(() => {
    if (archived) archivedStatusRef.current?.focus();
  }, [archived]);

  // Archived habits leave the plan; the board filters them out, and this
  // guard keeps a stale render from offering an editor for one.
  if (habit.archivedAt) return null;

  if (archived) {
    return (
      <div className="rounded-xl border bg-card p-3">
        <p
          ref={archivedStatusRef}
          tabIndex={-1}
          role="status"
          className="text-sm outline-none"
        >
          {habit.title} archived. Its history stays in Momentum and the
          calendar.
        </p>
      </div>
    );
  }

  function resetFields() {
    setTitle(habit.title);
    setTagsText(habit.tags.join(", "));
    setEffort(habit.effort);
    setScheduleKind(habit.schedule.kind);
    setWeekdays(
      habit.schedule.kind === "weekdays"
        ? [...habit.schedule.days]
        : [1, 2, 3, 4, 5],
    );
    setPerDayCount(
      habit.schedule.kind === "times-per-day"
        ? String(habit.schedule.count)
        : "1",
    );
    setPerWeekCount(
      habit.schedule.kind === "times-per-week"
        ? String(habit.schedule.count)
        : "1",
    );
    setError(null);
  }

  function buildSchedule(): Schedule | null {
    switch (scheduleKind) {
      case "daily":
        return { kind: "daily" };
      case "weekdays":
        if (weekdays.length === 0) return null;
        return { kind: "weekdays", days: [...weekdays].sort((a, b) => a - b) };
      case "times-per-day": {
        const count = clampCount(perDayCount, 1, 24);
        return count === null ? null : { kind: "times-per-day", count };
      }
      case "times-per-week": {
        const count = clampCount(perWeekCount, 1, 7);
        return count === null ? null : { kind: "times-per-week", count };
      }
    }
  }

  const schedule = buildSchedule();
  const canSave = title.trim().length > 0 && schedule !== null;

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!schedule || !title.trim()) return;
    setError(null);
    setStatus(null);
    startTransition(async () => {
      try {
        await updateHabit({
          habitId: habit.id,
          title: title.trim(),
          tags: parseTags(tagsText),
          effort,
          schedule,
        });
        setEditing(false);
        setStatus("Habit updated.");
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Habit could not be saved.",
        );
      }
    });
  }

  function cancelArchive() {
    setConfirmingArchive(false);
    // The trigger stays mounted while confirming, so focus can go straight
    // back to it as the panel closes.
    archiveButtonRef.current?.focus();
  }

  function confirmArchive() {
    setError(null);
    setStatus(null);
    startTransition(async () => {
      try {
        await archiveHabit({ habitId: habit.id });
        setConfirmingArchive(false);
        if (onArchived) {
          onArchived(habit.title);
        } else {
          setArchived(true);
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Habit could not be archived.",
        );
      }
    });
  }

  if (!editing) {
    return (
      <div className="rounded-xl border bg-card p-3">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{habit.title}</p>
            <p className="text-xs text-muted-foreground">
              {describeSchedule(habit.schedule)} · {habit.effort}
              {habit.tags.length > 0
                ? ` · ${habit.tags.map((t) => `#${t}`).join(" ")}`
                : ""}
            </p>
          </div>
          <Button
            aria-label={`Edit ${habit.title}`}
            variant="outline"
            size="sm"
            onPress={() => {
              setConfirmingArchive(false);
              resetFields();
              setStatus(null);
              setEditing(true);
            }}
          >
            <Pencil aria-hidden className="size-3.5" /> Edit
          </Button>
          <Button
            ref={archiveButtonRef}
            aria-label={`Archive ${habit.title}`}
            variant="ghost"
            size="sm"
            onPress={() => setConfirmingArchive(true)}
          >
            <Archive aria-hidden className="size-3.5" /> Archive
          </Button>
        </div>
        <p className="mt-1.5 text-xs text-muted-foreground">
          Archiving removes this habit from your plan. Its history stays in
          Momentum and the calendar.
        </p>
        {confirmingArchive ? (
          <div
            role="group"
            aria-label={`Confirm archiving ${habit.title}`}
            className="mt-3 space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
          >
            <p className="text-sm font-medium">Archive {habit.title}?</p>
            <p className="text-xs text-muted-foreground">
              This removes it from today&apos;s plan and stops it being
              scheduled. Its history stays in Momentum and the calendar. This
              can&apos;t be undone in the app.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                ref={cancelArchiveRef}
                variant="outline"
                size="sm"
                onPress={cancelArchive}
              >
                Cancel
              </Button>
              <Button
                aria-label={`Confirm archive ${habit.title}`}
                variant="destructive"
                size="sm"
                onPress={confirmArchive}
              >
                <Archive aria-hidden className="size-3.5" /> Archive habit
              </Button>
            </div>
          </div>
        ) : null}
        {status ? (
          <p role="status" className="mt-1.5 text-xs text-primary">
            {status}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-1.5 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form
      onSubmit={save}
      className="space-y-3 rounded-xl border bg-card p-3"
      aria-label={`Edit habit ${habit.title}`}
    >
      <div className="space-y-1.5">
        <label htmlFor={`${uid}-title`} className="text-sm font-medium">
          Title
        </label>
        <input
          id={`${uid}-title`}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className={INPUT_CLASS}
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${uid}-tags`} className="text-sm font-medium">
          Tags
        </label>
        <input
          id={`${uid}-tags`}
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
          placeholder="fitness, health"
          className={INPUT_CLASS}
        />
        <p className="text-xs text-muted-foreground">
          Separate tags with commas or spaces. Tags are normalized to lowercase.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor={`${uid}-effort`} className="text-sm font-medium">
            Effort
          </label>
          <select
            id={`${uid}-effort`}
            value={effort}
            onChange={(e) => setEffort(e.target.value as Effort)}
            className={INPUT_CLASS}
          >
            <option value="small">Small</option>
            <option value="medium">Medium</option>
            <option value="major">Major</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <label htmlFor={`${uid}-schedule`} className="text-sm font-medium">
            Schedule
          </label>
          <select
            id={`${uid}-schedule`}
            value={scheduleKind}
            onChange={(e) => {
              const kind = e.target.value as ScheduleKind;
              setScheduleKind(kind);
              if (kind === "weekdays" && habit.schedule.kind !== "weekdays") {
                setWeekdays([1, 2, 3, 4, 5]);
              }
            }}
            className={INPUT_CLASS}
          >
            <option value="daily">Daily</option>
            <option value="weekdays">Weekdays</option>
            <option value="times-per-day">Times per day</option>
            <option value="times-per-week">Times per week</option>
          </select>
        </div>
      </div>

      {scheduleKind === "weekdays" ? (
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">Days</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {WEEKDAYS.map((day) => (
              <label
                key={day.value}
                className="flex items-center gap-2 text-sm"
              >
                <input
                  type="checkbox"
                  checked={weekdays.includes(day.value)}
                  onChange={(e) =>
                    setWeekdays((prev) =>
                      e.target.checked
                        ? [...prev, day.value]
                        : prev.filter((d) => d !== day.value),
                    )
                  }
                  className="size-4 accent-primary"
                />
                {day.label}
              </label>
            ))}
          </div>
          {weekdays.length === 0 ? (
            <p className="text-xs text-destructive">Choose at least one day.</p>
          ) : null}
        </fieldset>
      ) : null}

      {scheduleKind === "times-per-day" ? (
        <div className="space-y-1.5">
          <label htmlFor={`${uid}-per-day`} className="text-sm font-medium">
            Times per day
          </label>
          <input
            id={`${uid}-per-day`}
            type="number"
            min={1}
            max={24}
            value={perDayCount}
            onChange={(e) => setPerDayCount(e.target.value)}
            className={cn(INPUT_CLASS, "max-w-32")}
          />
        </div>
      ) : null}

      {scheduleKind === "times-per-week" ? (
        <div className="space-y-1.5">
          <label htmlFor={`${uid}-per-week`} className="text-sm font-medium">
            Times per week
          </label>
          <input
            id={`${uid}-per-week`}
            type="number"
            min={1}
            max={7}
            value={perWeekCount}
            onChange={(e) => setPerWeekCount(e.target.value)}
            className={cn(INPUT_CLASS, "max-w-32")}
          />
          <p className="text-xs text-muted-foreground">
            The week closes on your chosen week-start day.
          </p>
        </div>
      ) : null}

      <p className="text-xs text-muted-foreground">
        Schedule changes apply from tomorrow if today is already recorded —
        otherwise from today. Past days keep their original credit.
      </p>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button variant="default" size="sm" type="submit" isDisabled={!canSave}>
          Save changes
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onPress={() => {
            resetFields();
            setEditing(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
