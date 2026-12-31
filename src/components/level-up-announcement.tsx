"use client";

// Level-up celebration (#6). Fires only on an actual level increase from
// the server-derived level prop, once per crossing, and never replays on
// reload or mode switch. Copy comes only from the active mode's
// levelUpTemplate; the announcement survives a mode switch with the new
// mode's wording because render derives text from the live mode prop.
//
// The announced baseline lives in a per-instance external store read via
// useSyncExternalStore: the server snapshot is empty (hydration-safe),
// and the effect only syncs the store from props/storage — it never
// sets React state directly.

import { useEffect, useState, useSyncExternalStore } from "react";
import { Sparkles, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  decideLevelAnnouncement,
  formatLevelUp,
  readAnnouncedLevel,
  recordAnnouncedLevel,
} from "@/lib/level-announcements";
import type { ModeCopy } from "@/lib/modes";

export interface LevelUpAnnouncementProps {
  playerId: string | null;
  level: number;
  mode: ModeCopy;
}

interface LevelStoreState {
  announcedLevel: number | null;
}

const SERVER_STATE: LevelStoreState = { announcedLevel: null };

interface LevelStore {
  subscribe: (onStoreChange: () => void) => () => void;
  getState: () => LevelStoreState;
  sync: (playerId: string | null, level: number) => void;
  dismiss: () => void;
}

function createLevelStore(): LevelStore {
  let state: LevelStoreState = SERVER_STATE;
  const listeners = new Set<() => void>();
  // Signed-out / storage-less baseline (session only).
  let memoryPlayerId: string | null | undefined;
  let memoryBaseline: number | null = null;

  function notify() {
    for (const listener of listeners) listener();
  }

  return {
    subscribe(onStoreChange) {
      listeners.add(onStoreChange);
      return () => {
        listeners.delete(onStoreChange);
      };
    },
    getState() {
      return state;
    },
    sync(playerId, level) {
      let storage: Storage | null = null;
      if (playerId !== null) {
        try {
          storage = window.localStorage;
        } catch {
          storage = null;
        }
      }
      let previous: number | null;
      if (playerId !== null && storage !== null) {
        previous = readAnnouncedLevel(storage, playerId);
        const decision = decideLevelAnnouncement(previous, level);
        if (decision.kind === "initialize") {
          recordAnnouncedLevel(storage, playerId, level);
        } else if (decision.kind === "announce") {
          recordAnnouncedLevel(storage, playerId, level);
          if (state.announcedLevel !== level) {
            state = { announcedLevel: level };
            notify();
          }
        }
        return;
      }
      if (memoryPlayerId !== playerId) {
        memoryPlayerId = playerId;
        memoryBaseline = null;
      }
      previous = memoryBaseline;
      const decision = decideLevelAnnouncement(previous, level);
      if (decision.kind === "initialize") {
        memoryBaseline = level;
      } else if (decision.kind === "announce") {
        memoryBaseline = level;
        if (state.announcedLevel !== level) {
          state = { announcedLevel: level };
          notify();
        }
      }
    },
    dismiss() {
      if (state.announcedLevel !== null) {
        state = { announcedLevel: null };
        notify();
      }
    },
  };
}

export function LevelUpAnnouncement({
  playerId,
  level,
  mode,
}: LevelUpAnnouncementProps) {
  const [store] = useState(createLevelStore);
  const state = useSyncExternalStore(
    store.subscribe,
    store.getState,
    () => SERVER_STATE,
  );

  useEffect(() => {
    store.sync(playerId, level);
  }, [level, playerId, store]);

  const announcedLevel = state.announcedLevel;
  if (announcedLevel === null) return null;

  // Reduced motion: animation classes are motion-safe only; copy always shows.
  return (
    <div
      role="status"
      className="mb-6 flex items-center gap-3 rounded-xl border border-primary/40 bg-primary/10 p-4"
    >
      <Sparkles
        aria-hidden
        className="size-6 shrink-0 text-primary motion-safe:animate-bounce"
      />
      <p className="min-w-0 flex-1 text-sm font-medium">
        {formatLevelUp(mode.levelUpTemplate, announcedLevel)}
      </p>
      <Button
        aria-label="Dismiss level announcement"
        variant="ghost"
        size="icon-sm"
        onPress={() => store.dismiss()}
      >
        <X aria-hidden className="size-4" />
      </Button>
    </div>
  );
}
