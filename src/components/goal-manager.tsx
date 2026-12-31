"use client";

// Goals + campaigns — the whole Goals section of the dashboard (backlog
// #4 pace/metric editing, #5 campaign lifecycle, #9 goal editing).
// Composition only: campaign cards/forms live in campaign-section.tsx,
// goal cards in goal-card.tsx, shared fields in goal-fields.tsx.

import {
  CampaignCard,
  CreateCampaignForm,
} from "@/components/campaign-section";
import { GoalCard } from "@/components/goal-card";
import { CreateGoalForm } from "@/components/goal-create-form";
import type { GoalView } from "@/components/goal-types";
import type { Campaign } from "@/lib/engine";
import type { ModeCopy } from "@/lib/modes";

export interface GoalManagerProps {
  goals: GoalView[];
  campaigns: Campaign[];
  todayKey: string;
  mode: ModeCopy;
}

/**
 * The full Goals section: campaigns (with lifecycle controls) on top, then
 * goals with scoring, pace, editing, and creation. Rendered by the board
 * in place of its previous inline Goals section.
 */
export function GoalManager({
  goals,
  campaigns,
  todayKey,
  mode,
}: GoalManagerProps) {
  return (
    <>
      <section aria-labelledby="campaigns-h" className="mb-10">
        <h2 id="campaigns-h" className="mb-3 text-lg font-semibold">
          {mode.campaign}s
        </h2>
        {campaigns.length === 0 ? (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
            No {mode.campaign.toLowerCase()}s yet. Start one below to group
            goals under one arc.
          </p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {campaigns.map((campaign) => (
              <CampaignCard
                key={campaign.id}
                campaign={campaign}
                todayKey={todayKey}
              />
            ))}
          </ul>
        )}
        <CreateCampaignForm mode={mode} />
      </section>

      <section aria-labelledby="goals-h" className="mb-10">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="goals-h" className="text-lg font-semibold">
            {mode.goals}
          </h2>
        </div>
        {goals.length === 0 ? (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
            No goals yet. Add one below and tag the actions that move it.
          </p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {goals.map((goal) => (
              <GoalCard
                key={goal.id}
                goal={goal}
                campaigns={campaigns}
                todayKey={todayKey}
                mode={mode}
              />
            ))}
          </ul>
        )}
        <CreateGoalForm campaigns={campaigns} todayKey={todayKey} />
      </section>
    </>
  );
}
