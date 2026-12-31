import type { ScoredGoalView } from "@/components/player-board";
import type { Goal } from "@/lib/engine";

/**
 * A scored goal as the page passes it to GoalManager: the board's view
 * plus the extended metric/campaign fields needed for editing (#4/#9).
 */
export type GoalView = ScoredGoalView & {
  metric?: Goal["metric"];
  campaignId?: string;
};
