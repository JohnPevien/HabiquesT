"use client";

// Offline sync provider (#7, ADR: Offline). The page wraps its whole
// output in <SyncProvider playerId>. Mutations from the board/calendar go
// through `enqueueAction`: the write is persisted to this player's
// localStorage synchronously (no lost writes), coalesced per target with
// latest-timestamp-wins, and flushed in order to the Server Actions —
// automatically on the `online` event and manually via "Sync now".
// A failed dispatch stops the flush, keeps the tail queued, and surfaces
// a visible per-action error with an explicit discard that resumes the
// tail (a permanently rejected edit must not wedge unrelated changes).
//
// Queue/error/connectivity state lives in per-instance external stores
// read via useSyncExternalStore: server snapshots are empty/online, so
// hydration matches, and effects only sync stores from browser/player
// changes — they never set React state directly.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  completeTaskAction,
  reopenTaskAction,
  setOccurrence,
  setRest,
} from "@/app/actions";
import { Button } from "@/components/ui/button";
import {
  discardEntry,
  enqueue as enqueuePure,
  flushQueueDetailed,
  loadQueue,
  queueStorageKey,
  queueTargetKey,
  saveQueue,
  type QueueEntry,
  type QueuedAction,
} from "@/lib/offline-queue";

export interface SyncError {
  entryId: string;
  message: string;
  action: QueuedAction | null;
}

export interface SyncContextValue {
  playerId: string | null;
  enqueueAction: (action: QueuedAction) => void;
  /** Queued entries in insertion order — boards overlay these for instant reflection. */
  pendingEntries: QueueEntry[];
  pendingCount: number;
  errors: SyncError[];
  isOnline: boolean;
  syncNow: () => Promise<void>;
  dismissError: (entryId: string) => void;
  /** Explicitly drop a failed entry (e.g. a locked correction) and resume the tail. */
  discardAction: (entryId: string) => void;
}

const SyncContext = createContext<SyncContextValue | null>(null);

export function useSync(): SyncContextValue | null {
  return useContext(SyncContext);
}

/** Human context for a queued action, shown beside its sync failure. */
export function describeQueuedAction(action: QueuedAction): string {
  switch (action.kind) {
    case "set-occurrence":
      return `Habit occurrence (${action.habitId}) on ${action.date} — ${action.metCount} done`;
    case "set-rest":
      return `Rest day for habit (${action.habitId}) on ${action.date}`;
    case "complete-task":
      return `Complete task (${action.taskId})`;
    case "reopen-task":
      return `Reopen task (${action.taskId})`;
  }
}

async function dispatch(action: QueuedAction, queuedAt: string): Promise<void> {
  switch (action.kind) {
    case "set-occurrence":
      await setOccurrence({
        habitId: action.habitId,
        date: action.date,
        metCount: action.metCount,
        queuedAt,
      });
      return;
    case "set-rest":
      await setRest({
        habitId: action.habitId,
        date: action.date,
        queuedAt,
      });
      return;
    case "complete-task":
      await completeTaskAction({ taskId: action.taskId, queuedAt });
      return;
    case "reopen-task":
      await reopenTaskAction({ taskId: action.taskId, queuedAt });
      return;
  }
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isOnlineNow(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}

function subscribeConnectivity(onStoreChange: () => void): () => void {
  window.addEventListener("online", onStoreChange);
  window.addEventListener("offline", onStoreChange);
  return () => {
    window.removeEventListener("online", onStoreChange);
    window.removeEventListener("offline", onStoreChange);
  };
}

// --- Queue store (per provider instance) -----------------------------------

interface SyncStoreState {
  entries: QueueEntry[];
  errors: SyncError[];
}

const SERVER_SYNC_STATE: SyncStoreState = { entries: [], errors: [] };

interface SyncStore {
  subscribe: (onStoreChange: () => void) => () => void;
  getState: () => SyncStoreState;
  getPlayerId: () => string | null;
  loadPlayer: (playerId: string | null) => void;
  setEntries: (entries: QueueEntry[]) => void;
  setErrors: (errors: SyncError[]) => void;
  addError: (error: SyncError) => void;
}

function createSyncStore(): SyncStore {
  let state: SyncStoreState = SERVER_SYNC_STATE;
  let playerId: string | null = null;
  const listeners = new Set<() => void>();

  function commit(next: SyncStoreState) {
    if (next === state) return;
    state = next;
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
    getPlayerId() {
      return playerId;
    },
    loadPlayer(nextPlayerId) {
      playerId = nextPlayerId;
      const storage = browserStorage();
      const entries =
        nextPlayerId !== null && storage !== null
          ? loadQueue(storage, queueStorageKey(nextPlayerId))
          : [];
      commit({ entries, errors: [] });
    },
    setEntries(entries) {
      commit({ ...state, entries });
    },
    setErrors(errors) {
      commit({ ...state, errors });
    },
    addError(error) {
      if (state.errors.some((e) => e.entryId === error.entryId)) return;
      commit({ ...state, errors: [...state.errors, error] });
    },
  };
}

// --- Provider ----------------------------------------------------------------

export function SyncProvider({
  playerId,
  children,
}: {
  playerId: string | null;
  children: ReactNode;
}) {
  const [store] = useState(createSyncStore);
  const state = useSyncExternalStore(
    store.subscribe,
    store.getState,
    () => SERVER_SYNC_STATE,
  );
  const isOnline = useSyncExternalStore(
    subscribeConnectivity,
    isOnlineNow,
    () => true,
  );
  const flushingRef = useRef<Promise<void> | null>(null);

  const persist = useCallback(
    (next: QueueEntry[]) => {
      const player = store.getPlayerId();
      if (player === null) return; // signed out: in-memory only, never another player's key
      const storage = browserStorage();
      if (storage === null) return;
      try {
        saveQueue(next, storage, queueStorageKey(player));
      } catch {
        store.addError({
          entryId: "storage",
          message:
            "Could not save queued changes on this device — they will sync only while this page stays open.",
          action: null,
        });
      }
    },
    [store],
  );

  const runFlush = useCallback(
    async (force: boolean): Promise<void> => {
      if (!force && !isOnlineNow()) return;
      const playerAtStart = store.getPlayerId();
      while (store.getState().entries.length > 0) {
        if (!force && !isOnlineNow()) return;
        const snapshot = store.getState().entries;
        const snapshotIds = new Set(snapshot.map((e) => e.id));
        const result = await flushQueueDetailed(snapshot, dispatch);
        // Player switched mid-flight: results belong to the previous
        // player's persisted queue; do not apply them to the new queue.
        if (store.getPlayerId() !== playerAtStart) return;
        const currentEntries = store.getState().entries;
        const currentIds = new Set(currentEntries.map((e) => e.id));
        const remainingStillPresent = result.remaining.filter((e) =>
          currentIds.has(e.id),
        );
        const addedDuring = currentEntries.filter(
          (e) => !snapshotIds.has(e.id),
        );
        const next = [...remainingStillPresent, ...addedDuring];
        store.setEntries(next);
        persist(next);
        const nextIds = new Set(next.map((e) => e.id));
        const doneTargets = new Set(
          result.dispatched.map((e) => queueTargetKey(e.action)),
        );
        // Retain storage warnings (no action) and errors for entries still
        // queued whose targets were not just dispatched; drop stale alerts
        // for coalesced-away entries or superseded targets.
        const retainedErrors = store
          .getState()
          .errors.filter(
            (e) =>
              e.action === null ||
              (nextIds.has(e.entryId) &&
                !doneTargets.has(queueTargetKey(e.action))),
          );
        const activeErrors = result.errors.filter((err) =>
          currentIds.has(err.entryId),
        );
        if (activeErrors.length > 0) {
          const byId = new Map<string, QueueEntry>(
            snapshot.map((e) => [e.id, e]),
          );
          const failures = activeErrors.map((err) => ({
            entryId: err.entryId,
            message: err.message,
            action: byId.get(err.entryId)?.action ?? null,
          }));
          const failedTargets = new Set<string>();
          for (const failure of failures) {
            if (failure.action) {
              failedTargets.add(queueTargetKey(failure.action));
            }
          }
          store.setErrors([
            ...retainedErrors.filter(
              (e) =>
                !failures.some((f) => f.entryId === e.entryId) &&
                !(e.action && failedTargets.has(queueTargetKey(e.action))),
            ),
            ...failures,
          ]);
          return;
        }
        store.setErrors(retainedErrors);
        const discardedDuring =
          remainingStillPresent.length < result.remaining.length;
        if (
          next.length === 0 ||
          (addedDuring.length === 0 && !discardedDuring)
        ) {
          return;
        }
        // Loop to coalesce and dispatch writes added during the flush, or to
        // flush undispatched tail entries when a failing entry was discarded
        // mid-flight (its discard-time flushNow joined this in-flight run).
      }
    },
    [persist, store],
  );

  const flushNow = useCallback(
    (force: boolean): Promise<void> => {
      if (flushingRef.current !== null) return flushingRef.current;
      const promise = runFlush(force).finally(() => {
        if (flushingRef.current === promise) flushingRef.current = null;
      });
      flushingRef.current = promise;
      return promise;
    },
    [runFlush],
  );

  const syncNow = useCallback(async () => {
    await flushNow(true);
  }, [flushNow]);

  const enqueueAction = useCallback(
    (action: QueuedAction) => {
      const next = enqueuePure(store.getState().entries, action);
      store.setEntries(next);
      persist(next); // synchronous: a queued write is never lost to a crash
      if (isOnlineNow()) void flushNow(false);
    },
    [flushNow, persist, store],
  );

  const dismissError = useCallback(
    (entryId: string) => {
      store.setErrors(
        store.getState().errors.filter((e) => e.entryId !== entryId),
      );
    },
    [store],
  );

  const discardAction = useCallback(
    (entryId: string) => {
      const next = discardEntry(store.getState().entries, entryId);
      store.setEntries(next);
      persist(next);
      store.setErrors(
        store.getState().errors.filter((e) => e.entryId !== entryId),
      );
      // Resume the tail: a permanently rejected edit (locked day) must
      // not wedge unrelated queued changes behind it forever.
      if (isOnlineNow()) void flushNow(false);
    },
    [flushNow, persist, store],
  );

  // Per-player load: switching players swaps queues wholesale; the
  // previous player's entries stay persisted under their own key.
  useEffect(() => {
    store.loadPlayer(playerId);
    if (store.getState().entries.length > 0 && isOnlineNow()) {
      void flushNow(false).then(() => {
        // A flush that was already in flight for the previous player
        // returns without touching this queue — give the new player's
        // entries their own pass (unless they just failed visibly).
        if (
          store.getPlayerId() === playerId &&
          store.getState().entries.length > 0 &&
          store.getState().errors.length === 0
        ) {
          void flushNow(false);
        }
      });
    }
  }, [flushNow, playerId, store]);

  // Flush automatically when the browser comes back online.
  useEffect(() => {
    const onOnline = () => {
      void flushNow(false);
    };
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
    };
  }, [flushNow]);

  const { entries: queue, errors } = state;
  const pendingCount = queue.length;

  return (
    <SyncContext.Provider
      value={{
        playerId,
        enqueueAction,
        pendingEntries: queue,
        pendingCount,
        errors,
        isOnline,
        syncNow,
        dismissError,
        discardAction,
      }}
    >
      {!isOnline || pendingCount > 0 || errors.length > 0 ? (
        <div className="mx-auto w-full max-w-5xl px-4 pt-4 sm:px-6">
          <div className="rounded-xl border bg-card p-3 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <p role="status" className="min-w-0 flex-1">
                {!isOnline ? "You are offline. " : ""}
                {pendingCount > 0
                  ? `${pendingCount} ${pendingCount === 1 ? "change" : "changes"} waiting to sync.`
                  : isOnline
                    ? "All changes synced."
                    : ""}
              </p>
              {pendingCount > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onPress={() => void syncNow()}
                >
                  Sync now
                </Button>
              ) : null}
            </div>
            {errors.length > 0 ? (
              <ul className="mt-2 space-y-1">
                {errors.map((error) => (
                  <li
                    key={error.entryId}
                    role="alert"
                    className="flex flex-wrap items-center gap-2 text-destructive"
                  >
                    <span className="min-w-0 flex-1">
                      Sync failed: {error.message}
                      {error.action ? (
                        <span className="block text-xs">
                          Failed change: {describeQueuedAction(error.action)}
                        </span>
                      ) : null}
                    </span>
                    {error.action ? (
                      <Button
                        aria-label={`Discard failed change: ${describeQueuedAction(error.action)}`}
                        variant="outline"
                        size="xs"
                        onPress={() => discardAction(error.entryId)}
                      >
                        Discard failed change
                      </Button>
                    ) : null}
                    <Button
                      aria-label={`Dismiss sync error: ${error.message}`}
                      variant="ghost"
                      size="xs"
                      onPress={() => dismissError(error.entryId)}
                    >
                      Dismiss
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
      {children}
    </SyncContext.Provider>
  );
}
