"use client";

// The goal fields shared by creation and editing (backlog #4/#9): title,
// watched tags, optional metric, target date, and campaign membership.
// One controlled component, two label sets — create and edit stay in sync.

import type { RefObject } from "react";

import { effectiveCampaignStatus } from "@/components/campaign-status";
import { selectInputClass, textInputClass } from "@/components/form-controls";
import type { GoalView } from "@/components/goal-types";
import type { Campaign, Goal } from "@/lib/engine";

export interface GoalFieldValues {
  title: string;
  tags: string;
  campaignId: string;
  hasMetric: boolean;
  metricTarget: string;
  metricCurrent: string;
  metricUnit: string;
  targetDate: string;
}

export const EMPTY_GOAL_FIELDS: GoalFieldValues = {
  title: "",
  tags: "",
  campaignId: "",
  hasMetric: false,
  metricTarget: "",
  metricCurrent: "",
  metricUnit: "",
  targetDate: "",
};

export function goalFieldsFromGoal(goal: GoalView): GoalFieldValues {
  return {
    title: goal.title,
    tags: goal.watchedTags.join(" "),
    campaignId: goal.campaignId ?? "",
    hasMetric: Boolean(goal.metric),
    metricTarget: goal.metric ? String(goal.metric.target) : "",
    metricCurrent: goal.metric ? String(goal.metric.current) : "",
    metricUnit: goal.metric?.unit ?? "",
    targetDate: goal.targetDate ?? "",
  };
}

type GoalMetric = NonNullable<Goal["metric"]>;

/** Validate metric fields; pace needs a real metric (backlog #4). */
export function readMetric(values: GoalFieldValues): {
  metric: GoalMetric | null;
  error: string | null;
} {
  if (!values.hasMetric) return { metric: null, error: null };
  const target = Number(values.metricTarget);
  if (!Number.isFinite(target) || target <= 0) {
    return { metric: null, error: "Metric target must be greater than 0." };
  }
  const current = Number(values.metricCurrent);
  if (!Number.isFinite(current) || current < 0) {
    return { metric: null, error: "Metric current can't be negative." };
  }
  if (!values.metricUnit.trim()) {
    return {
      metric: null,
      error: "Metric unit is required when tracking a metric.",
    };
  }
  return {
    metric: { target, current, unit: values.metricUnit.trim() },
    error: null,
  };
}

/**
 * Campaigns a goal may join: active ones, plus its current campaign when
 * that one has ended/archived (so membership stays visible and leavable,
 * but ended campaigns can't be newly joined — backlog #5).
 */
function joinableCampaigns(
  campaigns: Campaign[],
  todayKey: string,
  currentId: string | undefined,
): Campaign[] {
  return campaigns.filter(
    (c) =>
      effectiveCampaignStatus(c, todayKey) === "active" || c.id === currentId,
  );
}

function CampaignSelect({
  id,
  label,
  value,
  campaigns,
  todayKey,
  currentId,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  campaigns: Campaign[];
  todayKey: string;
  currentId?: string;
  onChange: (value: string) => void;
}) {
  const options = joinableCampaigns(campaigns, todayKey, currentId);
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={selectInputClass}
      >
        <option value="">No campaign</option>
        {options.map((c) => {
          const status = effectiveCampaignStatus(c, todayKey);
          const suffix =
            status === "ended"
              ? " (ended)"
              : status === "archived"
                ? " (archived)"
                : "";
          return (
            <option key={c.id} value={c.id}>
              {c.title}
              {suffix}
            </option>
          );
        })}
      </select>
    </div>
  );
}

function MetricFields({
  idPrefix,
  checkboxLabel,
  values,
  onPatch,
}: {
  idPrefix: string;
  checkboxLabel: string;
  values: GoalFieldValues;
  onPatch: (patch: Partial<GoalFieldValues>) => void;
}) {
  return (
    <div className="space-y-2">
      <label
        htmlFor={`${idPrefix}-has-metric`}
        className="flex items-center gap-2 text-sm font-medium"
      >
        <input
          id={`${idPrefix}-has-metric`}
          type="checkbox"
          checked={values.hasMetric}
          onChange={(e) => onPatch({ hasMetric: e.target.checked })}
          className="size-4 shrink-0 accent-primary outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        />
        {checkboxLabel}
      </label>
      {values.hasMetric ? (
        <div className="grid gap-2 sm:grid-cols-3">
          <div>
            <label
              htmlFor={`${idPrefix}-metric-target`}
              className="mb-1 block text-sm font-medium"
            >
              Metric target
            </label>
            <input
              id={`${idPrefix}-metric-target`}
              type="number"
              min="0"
              step="any"
              inputMode="decimal"
              value={values.metricTarget}
              onChange={(e) => onPatch({ metricTarget: e.target.value })}
              className={textInputClass}
            />
          </div>
          <div>
            <label
              htmlFor={`${idPrefix}-metric-current`}
              className="mb-1 block text-sm font-medium"
            >
              Metric current
            </label>
            <input
              id={`${idPrefix}-metric-current`}
              type="number"
              min="0"
              step="any"
              inputMode="decimal"
              value={values.metricCurrent}
              onChange={(e) => onPatch({ metricCurrent: e.target.value })}
              className={textInputClass}
            />
          </div>
          <div>
            <label
              htmlFor={`${idPrefix}-metric-unit`}
              className="mb-1 block text-sm font-medium"
            >
              Metric unit
            </label>
            <input
              id={`${idPrefix}-metric-unit`}
              type="text"
              placeholder="books"
              value={values.metricUnit}
              onChange={(e) => onPatch({ metricUnit: e.target.value })}
              className={textInputClass}
            />
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Without a metric and a target date, there is no pace shown.
        </p>
      )}
    </div>
  );
}

export interface GoalFieldLabels {
  title: string;
  tags: string;
  metricToggle: string;
  targetDate: string;
  campaign: string;
}

/**
 * All goal fields, controlled by the parent form. `tagsHint`/`dateHint`
 * render only when provided (the edit form explains retroactive retagging
 * and how to clear the date; creation stays terse).
 */
export function GoalFormFields({
  idPrefix,
  labels,
  values,
  onPatch,
  campaigns,
  todayKey,
  currentCampaignId,
  tagsHint,
  dateHint,
  titleRef,
  disabled,
}: {
  idPrefix: string;
  labels: GoalFieldLabels;
  values: GoalFieldValues;
  onPatch: (patch: Partial<GoalFieldValues>) => void;
  campaigns: Campaign[];
  todayKey: string;
  currentCampaignId?: string;
  tagsHint?: string;
  dateHint?: string;
  titleRef?: RefObject<HTMLInputElement | null>;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-3">
      <div>
        <label
          htmlFor={`${idPrefix}-title`}
          className="mb-1 block text-sm font-medium"
        >
          {labels.title}
        </label>
        <input
          ref={titleRef}
          id={`${idPrefix}-title`}
          type="text"
          value={values.title}
          onChange={(e) => onPatch({ title: e.target.value })}
          disabled={disabled}
          className={textInputClass}
        />
      </div>
      <div>
        <label
          htmlFor={`${idPrefix}-tags`}
          className="mb-1 block text-sm font-medium"
        >
          {labels.tags}
        </label>
        <input
          id={`${idPrefix}-tags`}
          type="text"
          value={values.tags}
          onChange={(e) => onPatch({ tags: e.target.value })}
          disabled={disabled}
          aria-describedby={tagsHint ? `${idPrefix}-tags-hint` : undefined}
          placeholder="fitness"
          className={textInputClass}
        />
        {tagsHint ? (
          <p
            id={`${idPrefix}-tags-hint`}
            className="mt-1 text-xs text-muted-foreground"
          >
            {tagsHint}
          </p>
        ) : null}
      </div>
      <MetricFields
        idPrefix={idPrefix}
        checkboxLabel={labels.metricToggle}
        values={values}
        onPatch={onPatch}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor={`${idPrefix}-date`}
            className="mb-1 block text-sm font-medium"
          >
            {labels.targetDate}
          </label>
          <input
            id={`${idPrefix}-date`}
            type="date"
            value={values.targetDate}
            onChange={(e) => onPatch({ targetDate: e.target.value })}
            disabled={disabled}
            aria-describedby={dateHint ? `${idPrefix}-date-hint` : undefined}
            className={textInputClass}
          />
          {dateHint ? (
            <p
              id={`${idPrefix}-date-hint`}
              className="mt-1 text-xs text-muted-foreground"
            >
              {dateHint}
            </p>
          ) : null}
        </div>
        <CampaignSelect
          id={`${idPrefix}-campaign`}
          label={labels.campaign}
          value={values.campaignId}
          campaigns={campaigns}
          todayKey={todayKey}
          currentId={currentCampaignId}
          onChange={(campaignId) => onPatch({ campaignId })}
        />
      </div>
    </div>
  );
}
