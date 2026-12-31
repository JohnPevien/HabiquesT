// Level-up announcement bookkeeping (#6). Pure decisions + per-player
// localStorage persistence so a crossing celebrates exactly once — the
// first level ever observed only initializes the baseline.

import type { QueueStorage } from "@/lib/offline-queue";

export function announcedLevelStorageKey(playerId: string): string {
  return `habiquest-announced-level:${playerId}`;
}

export function readAnnouncedLevel(
  storage: QueueStorage,
  playerId: string,
): number | null {
  try {
    const raw = storage.getItem(announcedLevelStorageKey(playerId));
    if (raw === null) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function recordAnnouncedLevel(
  storage: QueueStorage,
  playerId: string,
  level: number,
): void {
  try {
    storage.setItem(announcedLevelStorageKey(playerId), String(level));
  } catch {
    // Storage unavailable (private mode, quota) — the in-session
    // announcement still shows; only cross-session dedupe is lost.
  }
}

export type LevelAnnouncementDecision =
  { kind: "initialize" } | { kind: "announce" } | { kind: "none" };

/**
 * `previous` is the last level already accounted for (null = never seen).
 * A first observation initializes silently, so pre-existing levels never
 * replay a stale celebration after a reload or mode switch.
 */
export function decideLevelAnnouncement(
  previous: number | null,
  currentLevel: number,
): LevelAnnouncementDecision {
  if (previous === null) return { kind: "initialize" };
  if (currentLevel > previous) return { kind: "announce" };
  return { kind: "none" };
}

/** Substitute every "{level}" placeholder in a mode template. */
export function formatLevelUp(template: string, level: number): string {
  return template.split("{level}").join(String(level));
}
