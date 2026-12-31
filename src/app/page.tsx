import type { Metadata } from "next";

import { AccountSection } from "@/components/account-section";
import { CalendarPanel } from "@/components/calendar-panel";
import { PlayerBoard } from "@/components/player-board";
import { SetupWizard } from "@/components/setup-wizard";
import { SyncProvider } from "@/components/sync-provider";
import {
  computeGoalMomentum,
  computePace,
  levelFromXp,
  MOMENTUM_WINDOW_DAYS,
  type Campaign,
  type Goal,
} from "@/lib/engine";
import { addLocalDays, localDayKey } from "@/lib/local-time";
import { loadPlayerView } from "@/lib/load-player";
import { MODES } from "@/lib/modes";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "HabiquesT — habits, tasks & goals with Momentum",
  description:
    "Gamified habit, task and goal tracker. Rolling 7-day Momentum, permanent XP, three fantasy modes. Original worlds, not medical advice, private by default.",
};

/**
 * A goal's effective target date for Pace: its own date wins; otherwise a
 * linked, non-archived campaign contributes its end date (CONTEXT.md).
 */
function effectiveGoal(goal: Goal, campaignById: Map<string, Campaign>): Goal {
  if (goal.targetDate) return goal;
  const campaign = goal.campaignId
    ? campaignById.get(goal.campaignId)
    : undefined;
  if (!campaign || campaign.status === "archived") return goal;
  return { ...goal, targetDate: campaign.endAt };
}

export default async function Home() {
  const view = await loadPlayerView();
  const now = new Date();
  const mode = MODES[view.mode];

  const campaignById = new Map(
    view.state.campaigns.map((campaign) => [campaign.id, campaign] as const),
  );

  // Score every goal with the pure engine — Momentum is computed, never stored.
  const scored = view.state.goals.map((goal) => {
    const effective = effectiveGoal(goal, campaignById);
    const momentum = computeGoalMomentum(goal.id, {
      now,
      timezone: view.timezone,
      weekStart: view.weekStart,
      state: view.state,
    });
    const pace = computePace(effective, { now, timezone: view.timezone });
    return { goal, effective, momentum, pace };
  });

  const level = levelFromXp(view.xp);
  const todayKey = localDayKey(now, view.timezone);
  // 28-day trend grid: oldest first, today last.
  const dayKeys = Array.from({ length: 28 }, (_, i) =>
    addLocalDays(now, -(27 - i), view.timezone),
  );

  return (
    <SyncProvider key={view.playerId ?? "signed-out"} playerId={view.playerId}>
      {view.signedIn ? (
        <section
          aria-label="Today and timezone"
          className="mx-auto w-full max-w-5xl px-4 pt-6 sm:px-6"
        >
          <p className="text-xs text-muted-foreground">
            Today <time dateTime={todayKey}>{todayKey}</time> · Timezone{" "}
            {view.timezone} · Week starts{" "}
            {view.weekStart === 0 ? "Sunday" : "Monday"}
          </p>
        </section>
      ) : null}
      <PlayerBoard
        mode={mode}
        modeId={view.mode}
        theme={view.theme}
        signedIn={view.signedIn}
        timezone={view.timezone}
        displayName={view.displayName}
        playerId={view.playerId}
        weekStart={view.weekStart}
        campaigns={view.state.campaigns}
        goals={scored.map((s) => ({
          id: s.goal.id,
          title: s.goal.title,
          watchedTags: s.goal.watchedTags,
          ...(s.goal.metric ? { metric: s.goal.metric } : {}),
          ...(s.goal.campaignId ? { campaignId: s.goal.campaignId } : {}),
          // Board edits the goal's own date; pace above uses the effective
          // (possibly campaign-derived) date without copying it onto the goal.
          targetDate: s.goal.targetDate ?? null,
          achievedAt: s.goal.achievedAt ?? null,
          score: s.momentum.score,
          met: s.momentum.evidence.met,
          total: s.momentum.evidence.total,
          restartRecommended: s.momentum.restartRecommended,
          paceStatus: s.pace?.status ?? null,
        }))}
        habits={view.state.habits}
        tasks={view.state.tasks.map((t) => ({
          id: t.id,
          title: t.title,
          tags: t.tags,
          effort: t.effort,
          dueDate: t.dueDate,
          completedAt: t.completedAt,
        }))}
        occurrences={view.state.occurrences}
        level={level.level}
        xpIntoLevel={level.xpIntoLevel}
        xpForNext={level.xpForNext}
        windowDays={MOMENTUM_WINDOW_DAYS}
        todayKey={todayKey}
      />
      {view.signedIn &&
      view.state.goals.length === 0 &&
      view.state.habits.length === 0 ? (
        <div className="mx-auto w-full max-w-5xl px-4 pb-10 sm:px-6">
          <SetupWizard />
        </div>
      ) : null}
      {view.signedIn ? (
        <div className="mx-auto w-full max-w-5xl px-4 pb-10 sm:px-6">
          <AccountSection
            settings={{
              displayName: view.displayName,
              timezone: view.timezone,
              weekStart: view.weekStart,
              theme: view.theme,
            }}
          />
        </div>
      ) : null}
      {view.signedIn ? (
        <CalendarPanel
          habits={view.state.habits}
          occurrences={view.state.occurrences}
          timezone={view.timezone}
          dayKeys={dayKeys}
          todayKey={todayKey}
          weekStart={view.weekStart}
        />
      ) : null}
    </SyncProvider>
  );
}
