import { describe, expect, test } from "vitest";

import {
  type QueueEntry,
  type QueuedAction,
  coalescedEntries,
  discardEntry,
  enqueue,
  flushQueue,
  flushQueueDetailed,
  loadQueue,
  queueStorageKey,
  queueTargetKey,
  saveQueue,
} from "@/lib/offline-queue";

// A stub action recorder — flushQueue calls the dispatcher, not the DB.
function recordingDispatcher(log: string[]) {
  return async (action: QueuedAction) => {
    log.push(action.kind);
    // Simulate a network failure for a specific action id.
    if ("taskId" in action && action.taskId === "boom") {
      throw new Error("network down");
    }
  };
}

function sampleEntries(): QueueEntry[] {
  const base = { queuedAt: "2026-09-24T15:00:00.000Z" };
  return [
    {
      id: "q1",
      action: {
        kind: "set-occurrence",
        habitId: "h1",
        date: "2026-09-24",
        metCount: 1,
      },
      ...base,
    },
    {
      id: "q2",
      action: { kind: "complete-task", taskId: "t1" },
      ...base,
    },
  ];
}

describe("queue persistence", () => {
  test("saves and reloads entries intact", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    saveQueue(sampleEntries(), storage);
    const loaded = loadQueue(storage);
    expect(loaded).toHaveLength(2);
    expect(loaded[0].action.kind).toBe("set-occurrence");
  });

  test("corrupt storage yields an empty queue, not a crash", () => {
    const loaded = loadQueue({ getItem: () => "{not json", setItem: () => {} });
    expect(loaded).toEqual([]);
  });

  test("missing storage yields an empty queue", () => {
    const loaded = loadQueue({ getItem: () => null, setItem: () => {} });
    expect(loaded).toEqual([]);
  });
});

describe("enqueue", () => {
  test("appends with a stable unique id and timestamp", () => {
    const entries = enqueue([], {
      kind: "set-rest",
      habitId: "h1",
      date: "2026-09-24",
    });
    expect(entries).toHaveLength(1);
    expect(entries[0].action.kind).toBe("set-rest");
    expect(entries[0].id).toMatch(/^q-\d+-\d+$/);
    expect(Number.isNaN(Date.parse(entries[0].queuedAt))).toBe(false);
  });
});

describe("flushQueue — latest-action-timestamp wins (ADR: offline)", () => {
  test("replays in order and clears the queue on success", async () => {
    const log: string[] = [];
    const after = await flushQueue(sampleEntries(), recordingDispatcher(log));
    expect(log).toEqual(["set-occurrence", "complete-task"]);
    expect(after).toEqual([]);
  });

  test("an older action on the same occurrence loses to the newer one", async () => {
    const log: string[] = [];
    const entries: QueueEntry[] = [
      {
        id: "q-old",
        queuedAt: "2026-09-24T10:00:00.000Z",
        action: {
          kind: "set-occurrence",
          habitId: "h1",
          date: "2026-09-24",
          metCount: 0,
        },
      },
      {
        id: "q-new",
        queuedAt: "2026-09-24T12:00:00.000Z",
        action: {
          kind: "set-occurrence",
          habitId: "h1",
          date: "2026-09-24",
          metCount: 1,
        },
      },
    ];
    const after = await flushQueue(entries, recordingDispatcher(log));
    // Only ONE dispatch — the newer action replaced the older before replay.
    expect(log).toEqual(["set-occurrence"]);
    expect(after).toEqual([]);
  });

  test("unrelated actions on different targets both survive coalescing", async () => {
    const log: string[] = [];
    const entries: QueueEntry[] = [
      {
        id: "q-a",
        queuedAt: "2026-09-24T10:00:00.000Z",
        action: {
          kind: "set-occurrence",
          habitId: "h1",
          date: "2026-09-24",
          metCount: 1,
        },
      },
      {
        id: "q-b",
        queuedAt: "2026-09-24T11:00:00.000Z",
        action: {
          kind: "set-occurrence",
          habitId: "h2",
          date: "2026-09-24",
          metCount: 1,
        },
      },
    ];
    const after = await flushQueue(entries, recordingDispatcher(log));
    expect(log).toEqual(["set-occurrence", "set-occurrence"]);
    expect(after).toEqual([]);
  });

  test("a failing action stays in the queue; earlier successes are cleared", async () => {
    const log: string[] = [];
    const entries: QueueEntry[] = [
      {
        id: "q-ok",
        queuedAt: "2026-09-24T10:00:00.000Z",
        action: { kind: "complete-task", taskId: "t1" },
      },
      {
        id: "q-boom",
        queuedAt: "2026-09-24T11:00:00.000Z",
        action: { kind: "complete-task", taskId: "boom" },
      },
    ];
    const after = await flushQueue(entries, recordingDispatcher(log));
    expect(log).toEqual(["complete-task", "complete-task"]);
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe("q-boom");
  });
});

describe("cross-kind coalescing — same target, latest action wins", () => {
  test("a later rest supersedes an earlier occurrence edit for the same day", async () => {
    const dispatched: QueuedAction[] = [];
    const entries: QueueEntry[] = [
      {
        id: "q-occ",
        queuedAt: "2026-09-24T10:00:00.000Z",
        action: {
          kind: "set-occurrence",
          habitId: "h1",
          date: "2026-09-24",
          metCount: 1,
        },
      },
      {
        id: "q-rest",
        queuedAt: "2026-09-24T11:00:00.000Z",
        action: { kind: "set-rest", habitId: "h1", date: "2026-09-24" },
      },
    ];
    const after = await flushQueue(entries, async (action) => {
      dispatched.push(action);
    });
    expect(dispatched).toEqual([
      { kind: "set-rest", habitId: "h1", date: "2026-09-24" },
    ]);
    expect(after).toEqual([]);
  });

  test("a later occurrence edit supersedes an earlier rest for the same day", async () => {
    const dispatched: QueuedAction[] = [];
    const entries: QueueEntry[] = [
      {
        id: "q-rest",
        queuedAt: "2026-09-24T10:00:00.000Z",
        action: { kind: "set-rest", habitId: "h1", date: "2026-09-24" },
      },
      {
        id: "q-occ",
        queuedAt: "2026-09-24T11:00:00.000Z",
        action: {
          kind: "set-occurrence",
          habitId: "h1",
          date: "2026-09-24",
          metCount: 1,
        },
      },
    ];
    await flushQueue(entries, async (action) => {
      dispatched.push(action);
    });
    expect(dispatched).toEqual([
      {
        kind: "set-occurrence",
        habitId: "h1",
        date: "2026-09-24",
        metCount: 1,
      },
    ]);
  });

  test("complete then reopen on the same task replays only the reopen", async () => {
    const dispatched: QueuedAction[] = [];
    const entries: QueueEntry[] = [
      {
        id: "q-complete",
        queuedAt: "2026-09-24T10:00:00.000Z",
        action: { kind: "complete-task", taskId: "t1" },
      },
      {
        id: "q-reopen",
        queuedAt: "2026-09-24T11:00:00.000Z",
        action: { kind: "reopen-task", taskId: "t1" },
      },
    ];
    await flushQueue(entries, async (action) => {
      dispatched.push(action);
    });
    expect(dispatched).toEqual([{ kind: "reopen-task", taskId: "t1" }]);
  });

  test("different days of the same habit are different targets", async () => {
    const dispatched: QueuedAction[] = [];
    const entries: QueueEntry[] = [
      {
        id: "q-1",
        queuedAt: "2026-09-24T10:00:00.000Z",
        action: { kind: "set-rest", habitId: "h1", date: "2026-09-24" },
      },
      {
        id: "q-2",
        queuedAt: "2026-09-24T11:00:00.000Z",
        action: {
          kind: "set-occurrence",
          habitId: "h1",
          date: "2026-09-23",
          metCount: 1,
        },
      },
    ];
    await flushQueue(entries, async (action) => {
      dispatched.push(action);
    });
    expect(dispatched).toHaveLength(2);
  });
});

describe("ordered retries and error reporting", () => {
  test("dispatch stops at the first failure; later actions are not replayed out of order", async () => {
    const log: string[] = [];
    const entries: QueueEntry[] = [
      {
        id: "q-boom",
        queuedAt: "2026-09-24T10:00:00.000Z",
        action: { kind: "complete-task", taskId: "boom" },
      },
      {
        id: "q-after",
        queuedAt: "2026-09-24T11:00:00.000Z",
        action: { kind: "complete-task", taskId: "t2" },
      },
    ];
    const after = await flushQueue(entries, recordingDispatcher(log));
    // Only the failing action was attempted — t2 must wait its turn.
    expect(log).toEqual(["complete-task"]);
    expect(after.map((e) => e.id)).toEqual(["q-boom", "q-after"]);
  });

  test("flushQueueDetailed surfaces the failure message and keeps the entry", async () => {
    const result = await flushQueueDetailed(
      [
        {
          id: "q-boom",
          queuedAt: "2026-09-24T10:00:00.000Z",
          action: { kind: "complete-task", taskId: "boom" },
        },
      ],
      recordingDispatcher([]),
    );
    expect(result.remaining).toHaveLength(1);
    expect(result.errors).toEqual([
      expect.objectContaining({
        entryId: "q-boom",
        message: "network down",
      }),
    ]);
    expect(result.dispatched).toEqual([]);
  });

  test("the dispatcher receives each entry's queuedAt for conflict resolution", async () => {
    const seen: string[] = [];
    await flushQueueDetailed(sampleEntries(), async (_action, queuedAt) => {
      seen.push(queuedAt);
    });
    expect(seen).toEqual([
      "2026-09-24T15:00:00.000Z",
      "2026-09-24T15:00:00.000Z",
    ]);
  });

  test("a retry after fixing the failure replays the remainder in order", async () => {
    const entries: QueueEntry[] = [
      {
        id: "q-boom",
        queuedAt: "2026-09-24T10:00:00.000Z",
        action: { kind: "complete-task", taskId: "boom" },
      },
      {
        id: "q-after",
        queuedAt: "2026-09-24T11:00:00.000Z",
        action: { kind: "complete-task", taskId: "t2" },
      },
    ];
    const first = await flushQueueDetailed(entries, recordingDispatcher([]));
    const log: string[] = [];
    const second = await flushQueueDetailed(first.remaining, async (action) => {
      log.push("taskId" in action ? action.taskId : action.kind);
    });
    expect(log).toEqual(["boom", "t2"]);
    expect(second.remaining).toEqual([]);
    expect(second.errors).toEqual([]);
  });
});

describe("per-player storage", () => {
  test("queueStorageKey differs per player and namespaces the legacy key", () => {
    expect(queueStorageKey("player-a")).toBe(
      "habiquest-offline-queue:player-a",
    );
    expect(queueStorageKey("player-b")).not.toBe(queueStorageKey("player-a"));
  });

  test("queues saved under one player's key do not load under another's", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    saveQueue(sampleEntries(), storage, queueStorageKey("player-a"));
    expect(loadQueue(storage, queueStorageKey("player-a"))).toHaveLength(2);
    expect(loadQueue(storage, queueStorageKey("player-b"))).toEqual([]);
    // Legacy default key is untouched by per-player writes.
    expect(loadQueue(storage)).toEqual([]);
  });

  test("entries with unrecognized actions are dropped on load", () => {
    const raw = JSON.stringify([
      ...sampleEntries(),
      {
        id: "q-x",
        queuedAt: "2026-09-24T15:00:00.000Z",
        action: { kind: "nuke" },
      },
      { id: "q-y", queuedAt: "2026-09-24T15:00:00.000Z", action: null },
    ]);
    const loaded = loadQueue({
      getItem: () => raw,
      setItem: () => {},
    });
    expect(loaded).toHaveLength(2);
  });

  test("equal queuedAt timestamps prefer the later insertion", async () => {
    const dispatched: QueuedAction[] = [];
    const sameTime = "2026-09-24T10:00:00.000Z";
    const entries: QueueEntry[] = [
      {
        id: "q-first",
        queuedAt: sameTime,
        action: {
          kind: "set-occurrence",
          habitId: "h1",
          date: "2026-09-24",
          metCount: 1,
        },
      },
      {
        id: "q-second",
        queuedAt: sameTime,
        action: { kind: "set-rest", habitId: "h1", date: "2026-09-24" },
      },
    ];
    await flushQueue(entries, async (action) => {
      dispatched.push(action);
    });
    expect(dispatched).toEqual([
      { kind: "set-rest", habitId: "h1", date: "2026-09-24" },
    ]);
    expect(coalescedEntries(entries).map((e) => e.id)).toEqual(["q-second"]);
  });

  test("entries with invalid queuedAt dates are rejected on load", () => {
    const raw = JSON.stringify([
      ...sampleEntries(),
      {
        id: "q-bad-date",
        queuedAt: "not-a-date",
        action: { kind: "complete-task", taskId: "t9" },
      },
      {
        id: "q-empty-date",
        queuedAt: "",
        action: { kind: "complete-task", taskId: "t8" },
      },
    ]);
    const loaded = loadQueue({ getItem: () => raw, setItem: () => {} });
    expect(loaded.map((e) => e.id)).toEqual(["q1", "q2"]);
  });

  test("discardEntry removes only the named entry, preserving order", () => {
    const entries = sampleEntries();
    const after = discardEntry(entries, "q1");
    expect(after.map((e) => e.id)).toEqual(["q2"]);
    expect(discardEntry(entries, "missing")).toHaveLength(2);
  });

  test("queueTargetKey is shared across kinds for the same target", () => {
    expect(
      queueTargetKey({
        kind: "set-occurrence",
        habitId: "h1",
        date: "2026-09-24",
        metCount: 1,
      }),
    ).toBe(
      queueTargetKey({ kind: "set-rest", habitId: "h1", date: "2026-09-24" }),
    );
    expect(queueTargetKey({ kind: "complete-task", taskId: "t1" })).toBe(
      queueTargetKey({ kind: "reopen-task", taskId: "t1" }),
    );
    expect(queueTargetKey({ kind: "complete-task", taskId: "t1" })).not.toBe(
      queueTargetKey({ kind: "complete-task", taskId: "t2" }),
    );
  });

  test("enqueue accepts an explicit queuedAt timestamp", () => {
    const entries = enqueue(
      [],
      { kind: "set-rest", habitId: "h1", date: "2026-09-24" },
      "2026-09-24T12:00:00.000Z",
    );
    expect(entries[0].queuedAt).toBe("2026-09-24T12:00:00.000Z");
  });
});
