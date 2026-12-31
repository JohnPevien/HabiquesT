"use client";

// Goal creation, reusing the same GoalFormFields as editing (backlog #9).
// Optional metric/date/campaign are sent only when set, matching the
// existing createGoal contract.

import { useState, useTransition } from "react";
import type * as React from "react";
import { Plus } from "lucide-react";

import { createGoal } from "@/app/actions";
import { FormError, readableError } from "@/components/form-controls";
import {
  EMPTY_GOAL_FIELDS,
  GoalFormFields,
  readMetric,
  type GoalFieldValues,
} from "@/components/goal-fields";
import { parseTagList } from "@/components/tag-list";
import { buttonVariants } from "@/components/ui/button";
import type { Campaign } from "@/lib/engine";

export function CreateGoalForm({
  campaigns,
  todayKey,
}: {
  campaigns: Campaign[];
  todayKey: string;
}) {
  const [values, setValues] = useState<GoalFieldValues>(EMPTY_GOAL_FIELDS);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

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
        await createGoal({
          title: values.title.trim(),
          watchedTags: parseTagList(values.tags),
          ...(metric ? { metric } : {}),
          ...(values.targetDate ? { targetDate: values.targetDate } : {}),
          ...(values.campaignId ? { campaignId: values.campaignId } : {}),
        });
        setValues(EMPTY_GOAL_FIELDS);
      } catch (e) {
        setError(readableError(e, "Could not create this goal. Try again."));
      }
    });
  }

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3 rounded-xl border border-dashed p-4"
    >
      <GoalFormFields
        idPrefix="new-goal"
        labels={{
          title: "New goal title",
          tags: "Tags for new goal",
          metricToggle: "Add a metric",
          targetDate: "Target date for new goal",
          campaign: "Campaign for new goal",
        }}
        values={values}
        onPatch={patch}
        campaigns={campaigns}
        todayKey={todayKey}
        disabled={pending}
      />
      <FormError message={error} />
      <button
        type="submit"
        disabled={pending || !values.title.trim()}
        className={buttonVariants({ size: "sm" })}
      >
        <Plus aria-hidden className="size-3.5" /> Add goal
      </button>
    </form>
  );
}
