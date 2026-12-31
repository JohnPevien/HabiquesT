// Offline queue — read cache, queue edits, latest-action-timestamp wins
// (ADR: Offline). Pure logic; storage is injected so tests and the browser
// (localStorage) use the same code.

export type QueuedAction =
  | { kind: "set-occurrence"; habitId: string; date: string; metCount: number }
  | { kind: "set-rest"; habitId: string; date: string }
  | { kind: "complete-task"; taskId: string }
  | { kind: "reopen-task"; taskId: string };

export interface QueueEntry {
  id: string;
  queuedAt: string; // ISO timestamp — the conflict-resolution key
  action: QueuedAction;
}

/** Storage adapter: browser passes localStorage, tests pass closures. */
export interface QueueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Legacy single-player key; per-player keys namespace beneath it. */
export const OFFLINE_QUEUE_STORAGE_KEY = "habiquest-offline-queue";

/** Storage key for one player's queue — queues never leak across players. */
export function queueStorageKey(playerId: string): string {
  return `${OFFLINE_QUEUE_STORAGE_KEY}:${playerId}`;
}

let counter = 0;

export function enqueue(
  queue: QueueEntry[],
  action: QueuedAction,
  queuedAt: string = new Date().toISOString(),
): QueueEntry[] {
  counter += 1;
  return [
    ...queue,
    {
      id: `q-${Date.now()}-${counter}`,
      queuedAt,
      action,
    },
  ];
}

export function saveQueue(
  queue: QueueEntry[],
  storage: QueueStorage,
  storageKey: string = OFFLINE_QUEUE_STORAGE_KEY,
): void {
  storage.setItem(storageKey, JSON.stringify(queue));
}

const ACTION_KINDS: ReadonlySet<string> = new Set([
  "set-occurrence",
  "set-rest",
  "complete-task",
  "reopen-task",
]);

function isQueueEntry(value: unknown): value is QueueEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as QueueEntry;
  if (typeof entry.id !== "string") return false;
  if (typeof entry.queuedAt !== "string") return false;
  if (Number.isNaN(Date.parse(entry.queuedAt))) return false;
  if (typeof entry.action !== "object" || entry.action === null) return false;
  if (!ACTION_KINDS.has(entry.action.kind)) return false;
  if (
    (entry.action.kind === "set-occurrence" ||
      entry.action.kind === "set-rest") &&
    (typeof entry.action.habitId !== "string" ||
      typeof entry.action.date !== "string")
  ) {
    return false;
  }
  if (entry.action.kind === "set-occurrence") {
    return typeof entry.action.metCount === "number";
  }
  if (
    (entry.action.kind === "complete-task" ||
      entry.action.kind === "reopen-task") &&
    typeof entry.action.taskId !== "string"
  ) {
    return false;
  }
  return true;
}

export function loadQueue(
  storage: QueueStorage,
  storageKey: string = OFFLINE_QUEUE_STORAGE_KEY,
): QueueEntry[] {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isQueueEntry);
  } catch {
    // Corrupt or unavailable storage — start clean rather than crash.
    return [];
  }
}

/**
 * Identity of the target an action mutates — the coalescing key.
 * Cross-kind on purpose: a rest and an occurrence edit for the same habit
 * day target the same record, and complete/reopen target the same task, so
 * only the latest action per target may replay.
 */
export function queueTargetKey(action: QueuedAction): string {
  if (action.kind === "set-occurrence" || action.kind === "set-rest") {
    return `occurrence:${action.habitId}:${action.date}`;
  }
  return `task:${action.taskId}`;
}

export type QueueDispatcher = (
  action: QueuedAction,
  queuedAt: string,
) => Promise<void>;

export interface FlushError {
  entryId: string;
  message: string;
}

export interface FlushResult {
  /** Entries not yet dispatched — the failed entry first, then its tail. */
  remaining: QueueEntry[];
  /** Entries dispatched successfully during this flush. */
  dispatched: QueueEntry[];
  /** The first failure (dispatch stops there to preserve order). */
  errors: FlushError[];
}

/**
 * Latest-wins per target, preserving original queue order of the winners.
 * Equal queuedAt timestamps prefer the later insertion — queue order is
 * the only remaining tie-break, and the later edit is the player's last word.
 */
export function coalescedEntries(queue: QueueEntry[]): QueueEntry[] {
  const latestByTarget = new Map<string, QueueEntry>();
  for (const entry of queue) {
    const key = queueTargetKey(entry.action);
    const existing = latestByTarget.get(key);
    if (
      !existing ||
      Date.parse(entry.queuedAt) >= Date.parse(existing.queuedAt)
    ) {
      latestByTarget.set(key, entry);
    }
  }
  return queue.filter(
    (entry) => latestByTarget.get(queueTargetKey(entry.action)) === entry,
  );
}

/** Remove one entry (explicit user discard of a failed change), order kept. */
export function discardEntry(
  queue: QueueEntry[],
  entryId: string,
): QueueEntry[] {
  return queue.filter((entry) => entry.id !== entryId);
}

/**
 * Coalesce: for the same action target, only the LATEST queuedAt survives.
 * Replay in queue order. Dispatch stops at the first failure — the failed
 * entry and everything after it stay queued, in order, for the next flush.
 */
export async function flushQueueDetailed(
  queue: QueueEntry[],
  dispatch: QueueDispatcher,
): Promise<FlushResult> {
  const winners = coalescedEntries(queue);

  const dispatched: QueueEntry[] = [];
  const errors: FlushError[] = [];
  for (let i = 0; i < winners.length; i += 1) {
    const entry = winners[i];
    try {
      await dispatch(entry.action, entry.queuedAt);
      dispatched.push(entry);
    } catch (error) {
      errors.push({
        entryId: entry.id,
        message: error instanceof Error ? error.message : String(error),
      });
      return { remaining: winners.slice(i), dispatched, errors };
    }
  }
  return { remaining: [], dispatched, errors };
}

/** Back-compatible flush returning only the entries still queued. */
export async function flushQueue(
  queue: QueueEntry[],
  dispatch: QueueDispatcher,
): Promise<QueueEntry[]> {
  const result = await flushQueueDetailed(queue, dispatch);
  return result.remaining;
}
