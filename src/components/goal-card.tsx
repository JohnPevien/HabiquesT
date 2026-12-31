"use client";

// One goal card: Momentum/pace display, achieved state, edit-in-place,
// mark-achieved, and confirmed delete (backlog #4/#9). Editing reuses the
// shared GoalFormFields; clearing the date or metric sends explicit nulls.

import { useEffect, useRef, useState, useTransition } from "react";
import type * as React from "react";
import { Pencil, RotateCcw, Sparkles, Trash2 } from "lucide-react";

import { achieveGoal, deleteGoal, updateGoal } from "@/app/actions";
import {
  ConfirmControls,
  FormError,
  readableError,
} from "@/components/form-controls";
import {
  GoalFormFields,
  goalFieldsFromGoal,
  readMetric,
  type GoalFieldValues,
} from "@/components/goal-fields";
import type { GoalView } from "@/components/goal-types";
import { parseTagList } from "@/components/tag-list";
import { Button, buttonVariants } from "@/components/ui/button";
import type { Campaign } from "@/lib/engine";
import type { ModeCopy } from "@/lib/modes";
import { cn } from "@/lib/utils";

const PACE_LABEL: Record<"ahead" | "on-pace" | "behind", string> = {
  ahead: "Ahead",
  "on-pace": "On pace",
  behind: "Behind",
};

function GoalEditForm({
  goal,
  campaigns,
  todayKey,
  onDone,
  onCancel,
}: {
  goal: GoalView;
  campaigns: Campaign[];
  todayKey: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<GoalFieldValues>(() =>
    goalFieldsFromGoal(goal),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    titleRef.current?.focus();
    titleRef.current?.select();
  }, []);

  function patch(next: Partial<GoalFieldValues>) {
    setValues((v) => ({ ...v, ...next }));
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (!values.title.trim()) {
      setError("Goal title is required.");
      return;
    }
    const { metric, error: metricError } = readMetric(values);
    if (metricError) {
      setError(metricError);
      return;
    }
    startTransition(async () => {
      try {
        await updateGoal({
          goalId: goal.id,
          title: values.title.trim(),
          watchedTags: parseTagList(values.tags),
          metric,
          // Explicit date, independent of campaign: an emptied date field
          // clears the goal's own target date even with no campaign.
          targetDate: values.targetDate || null,
          campaignId: values.campaignId || null,
        });
        onDone();
      } catch (e) {
        setError(readableError(e, "Could not save this goal. Try again."));
      }
    });
  }

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3 rounded-lg border bg-muted/30 p-3"
    >
      <GoalFormFields
        idPrefix={`edit-${goal.id}`}
        labels={{
          title: "Goal title",
          tags: "Watched tags",
          metricToggle: "Track a metric",
          targetDate: "Target date",
          campaign: "Campaign",
        }}
        values={values}
        onPatch={patch}
        campaigns={campaigns}
        todayKey={todayKey}
        currentCampaignId={goal.campaignId}
        tagsHint="Separate tags with spaces. Changes apply to the full history — Momentum recomputes."
        dateHint="Leave empty for no target date."
        titleRef={titleRef}
        disabled={pending}
      />
      <FormError message={error} />
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending}
          aria-label={`Save changes to ${goal.title}`}
          className={buttonVariants({ size: "sm" })}
        >
          Save changes
        </button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Cancel editing ${goal.title}`}
          onPress={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function GoalCard({
  goal,
  campaigns,
  todayKey,
  mode,
}: {
  goal: GoalView;
  campaigns: Campaign[];
  todayKey: string;
  mode: ModeCopy;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const removeButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef(false);
  const campaign = campaigns.find((c) => c.id === goal.campaignId);

  useEffect(() => {
    if (!confirmingDelete && returnFocusRef.current) {
      returnFocusRef.current = false;
      removeButtonRef.current?.focus();
    }
  }, [confirmingDelete]);

  function closeEditor() {
    setEditing(false);
    editButtonRef.current?.focus();
  }

  function markAchieved() {
    setError(null);
    startTransition(async () => {
      try {
        await achieveGoal({ goalId: goal.id });
      } catch (e) {
        setError(
          readableError(e, "Could not mark this goal achieved. Try again."),
        );
      }
    });
  }

  function removeGoal() {
    setError(null);
    startTransition(async () => {
      try {
        await deleteGoal({ goalId: goal.id });
        setConfirmingDelete(false);
      } catch (e) {
        setError(readableError(e, "Could not delete this goal. Try again."));
      }
    });
  }

  return (
    <li className="rounded-xl border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-medium">{goal.title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {goal.watchedTags.length > 0
              ? `watching ${goal.watchedTags.map((t) => `#${t}`).join(" ")}`
              : "watching no tags yet"}
            {goal.targetDate ? ` · until ${goal.targetDate}` : ""}
            {campaign ? ` · ${mode.campaign}: ${campaign.title}` : ""}
          </p>
          {goal.metric ? (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {goal.metric.current} of {goal.metric.target} {goal.metric.unit}
            </p>
          ) : null}
        </div>
        {goal.achievedAt ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
            <Sparkles aria-hidden className="size-3.5" /> Achieved
          </span>
        ) : goal.paceStatus ? (
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-xs font-medium",
              goal.paceStatus === "ahead" && "bg-primary/10 text-primary",
              goal.paceStatus === "on-pace" && "bg-muted text-foreground",
              goal.paceStatus === "behind" &&
                "bg-destructive/10 text-destructive",
            )}
          >
            {PACE_LABEL[goal.paceStatus]}
          </span>
        ) : null}
      </div>

      {goal.score === null ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {goal.achievedAt
            ? "Goal achieved — no further periods required."
            : "No score yet — schedule actions to begin."}
        </p>
      ) : goal.restartRecommended ? (
        <div className="mt-3 flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2">
          <p className="text-sm text-muted-foreground">
            {mode.momentum} reset — today is a fresh start.
          </p>
          <RotateCcw aria-hidden className="size-4 text-primary" />
        </div>
      ) : (
        <>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums">
              {goal.score}%
            </span>
            <span className="text-xs text-muted-foreground">
              {goal.met} of {goal.total} planned{" "}
              {goal.total === 1 ? "period" : "periods"} · last 7 days
            </span>
          </div>
          <div
            aria-hidden
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{ width: `${goal.score}%` }}
            />
          </div>
        </>
      )}

      {editing ? (
        <GoalEditForm
          goal={goal}
          campaigns={campaigns}
          todayKey={todayKey}
          onDone={closeEditor}
          onCancel={closeEditor}
        />
      ) : null}

      <div className="mt-3">
        <FormError message={error} />
        {confirmingDelete ? (
          <ConfirmControls
            prompt={`Delete “${goal.title}”? This removes the goal and its history. This can't be undone.`}
            confirmText="Delete goal"
            confirmAriaLabel={`Confirm delete ${goal.title}`}
            cancelAriaLabel={`Cancel delete ${goal.title}`}
            onConfirm={removeGoal}
            onCancel={() => {
              returnFocusRef.current = true;
              setConfirmingDelete(false);
            }}
          />
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              ref={editButtonRef}
              variant="ghost"
              size="sm"
              aria-label={`Edit ${goal.title}`}
              isDisabled={pending}
              onPress={() => setEditing((v) => !v)}
            >
              <Pencil aria-hidden className="size-3.5" /> Edit
            </Button>
            {goal.achievedAt ? null : (
              <Button
                variant="outline"
                size="sm"
                aria-label={`Mark ${goal.title} achieved`}
                isDisabled={pending}
                onPress={markAchieved}
              >
                Mark achieved
              </Button>
            )}
            <Button
              ref={removeButtonRef}
              variant="ghost"
              size="sm"
              aria-label={`Remove ${goal.title}`}
              isDisabled={pending}
              onPress={() => setConfirmingDelete(true)}
            >
              <Trash2 aria-hidden className="size-3.5" /> Remove
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}
