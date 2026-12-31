import type { Campaign } from "@/lib/engine";
import { dayDiff } from "@/lib/local-time";

/**
 * Campaign end semantics: `endAt` is the FIRST EXCLUDED day. A 30-day
 * campaign starting on `startAt` spans startAt … startAt+29; on
 * startAt+30 (= endAt) it has ended. So a campaign is ended once
 * todayKey >= endAt, even if its stored status still says active.
 * Archived is terminal and read-only; goals inside keep their history
 * and stay editable (backlog #5).
 */
export function effectiveCampaignStatus(
  campaign: Campaign,
  todayKey: string,
): Campaign["status"] {
  if (campaign.status === "archived") return "archived";
  if (campaign.status === "ended" || todayKey >= campaign.endAt) {
    return "ended";
  }
  return "active";
}

/** Countdown copy: days until the first excluded day (endAt). */
export function campaignDaysLabel(
  campaign: Campaign,
  todayKey: string,
): string {
  const status = effectiveCampaignStatus(campaign, todayKey);
  if (status === "archived") return "Archived";
  if (status === "ended") {
    const ago = dayDiff(campaign.endAt, todayKey);
    if (ago > 0) return `Ended ${ago} ${ago === 1 ? "day" : "days"} ago`;
    return "Ended";
  }
  const left = dayDiff(todayKey, campaign.endAt);
  return `${left} ${left === 1 ? "day" : "days"} left`;
}
