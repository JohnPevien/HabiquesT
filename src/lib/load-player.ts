// Server-side data loading for the dashboard. PlayerState assembled from
// the player's rows; the pure engine does all scoring.

import "server-only";

import { desc, eq } from "drizzle-orm";

import { db } from "@/db/client";
import { campaigns, goals, habits, occurrences, tasks } from "@/db/schema";
import { currentUserId, ensureProfileForUser } from "@/db/guard";
import { isCampaignEnded, totalStoredXp } from "@/lib/action-validation";
import type { Effort, PlayerState, Schedule } from "@/lib/engine";
import { localDayKey } from "@/lib/local-time";
import { isModeId, type ModeId } from "@/lib/modes";

export interface PlayerView {
  signedIn: boolean;
  /** Verified player id, or null when signed out (level-up dedupe, ownership). */
  playerId: string | null;
  timezone: string;
  weekStart: 0 | 1;
  mode: ModeId;
  theme: "system" | "light" | "dark";
  displayName: string;
  state: PlayerState;
  /** Level info derived from total XP awarded across completions. */
  xp: number;
}

export async function loadPlayerView(): Promise<PlayerView> {
  const userId = await currentUserId();
  if (!userId) {
    return {
      signedIn: false,
      playerId: null,
      timezone: "UTC",
      weekStart: 1,
      mode: "rpg",
      theme: "system",
      displayName: "Player",
      state: {
        goals: [],
        habits: [],
        occurrences: [],
        tasks: [],
        campaigns: [],
        xp: 0,
      },
      xp: 0,
    };
  }

  // Real lazy initialization: a signed-in player always has a profile row,
  // so settings shown here are the persisted ones — never fabricated defaults.
  const profile = await ensureProfileForUser(userId);
  const todayKey = localDayKey(new Date(), profile.timezone);
  const [goalRows, habitRows, occRows, taskRows, campaignRows] =
    await Promise.all([
      db
        .select()
        .from(goals)
        .where(eq(goals.userId, userId))
        .orderBy(desc(goals.createdAt)),
      db.select().from(habits).where(eq(habits.userId, userId)),
      db.select().from(occurrences).where(eq(occurrences.userId, userId)),
      db
        .select()
        .from(tasks)
        .where(eq(tasks.userId, userId))
        .orderBy(desc(tasks.createdAt)),
      db.select().from(campaigns).where(eq(campaigns.userId, userId)),
    ]);

  const state: PlayerState = {
    goals: goalRows.map((g) => ({
      id: g.id,
      title: g.title,
      watchedTags: (g.watchedTags ?? []) as string[],
      ...(g.metric
        ? {
            metric: g.metric as {
              target: number;
              current: number;
              unit: string;
            },
          }
        : {}),
      ...(g.targetDate ? { targetDate: g.targetDate } : {}),
      ...(g.campaignId ? { campaignId: g.campaignId } : {}),
      ...(g.achievedAt ? { achievedAt: g.achievedAt.toISOString() } : {}),
      createdAt: g.createdAt,
    })),
    habits: habitRows.map((h) => ({
      id: h.id,
      title: h.title,
      tags: (h.tags ?? []) as string[],
      effort: h.effort as Effort,
      schedule: h.schedule as Schedule,
      ...(h.scheduleHistory && h.scheduleHistory.length > 0
        ? { scheduleHistory: h.scheduleHistory }
        : {}),
      ...(h.archivedAt ? { archivedAt: h.archivedAt } : {}),
      createdAt: h.createdAt,
    })),
    occurrences: occRows.map((o) => ({
      id: o.id,
      habitId: o.habitId,
      date: o.date,
      metCount: o.metCount,
      targetCount: o.targetCount,
      isRest: o.isRest,
      status: o.status as "pending" | "met" | "partial" | "missed" | "rest",
      xpAwarded: o.xpAwarded,
    })),
    tasks: taskRows.map((t) => ({
      id: t.id,
      title: t.title,
      tags: (t.tags ?? []) as string[],
      effort: t.effort as Effort,
      dueDate: t.dueDate,
      completedAt: t.completedAt ? t.completedAt.toISOString() : null,
      xpAwarded: t.xpAwarded,
      createdAt: t.createdAt,
    })),
    campaigns: campaignRows.map((c) => ({
      id: c.id,
      title: c.title,
      lengthDays: c.lengthDays as 30 | 60 | 90,
      startAt: c.startAt,
      endAt: c.endAt,
      // Derived read: a stored "active" row past its endAt date is ended.
      status:
        c.status === "archived"
          ? "archived"
          : isCampaignEnded(c, todayKey)
            ? "ended"
            : "active",
    })),
    xp: 0,
  };

  // Total XP from stored award points — permanent, so effort edits, rests
  // and reopens cannot change what a past completion earned.
  const xp = totalStoredXp({
    habits: habitRows.map((h) => ({ id: h.id, effort: h.effort as Effort })),
    occurrences: occRows,
    tasks: taskRows.map((t) => ({
      effort: t.effort as Effort,
      xpAwarded: t.xpAwarded,
      xpPoints: t.xpPoints,
    })),
  });
  state.xp = xp;

  const mode = isModeId(profile.mode) ? (profile.mode as ModeId) : "rpg";

  return {
    signedIn: true,
    playerId: userId,
    timezone: profile.timezone,
    weekStart: profile.weekStart === 0 ? 0 : 1,
    mode,
    theme: (["system", "light", "dark"] as const).includes(
      profile.theme as "system" | "light" | "dark",
    )
      ? (profile.theme as "system" | "light" | "dark")
      : "system",
    displayName: profile.displayName,
    state,
    xp,
  };
}
