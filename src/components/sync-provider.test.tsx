import { renderToString } from "react-dom/server";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  completeTaskAction,
  reopenTaskAction,
  setOccurrence,
  setRest,
} from "@/app/actions";
import type { QueuedAction } from "@/lib/offline-queue";
import { SyncProvider, useSync } from "@/components/sync-provider";

vi.mock("@/app/actions", () => ({
  setOccurrence: vi.fn(async () => {}),
  setRest: vi.fn(async () => {}),
  completeTaskAction: vi.fn(async () => {}),
  reopenTaskAction: vi.fn(async () => {}),
}));

const mockedSetOccurrence = vi.mocked(setOccurrence);
const mockedSetRest = vi.mocked(setRest);
const mockedCompleteTask = vi.mocked(completeTaskAction);
const mockedReopenTask = vi.mocked(reopenTaskAction);

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    value: online,
    configurable: true,
  });
}

function fireConnectivity(online: boolean) {
  setOnline(online);
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function EnqueueControls() {
  const sync = useSync();
  const enqueue = (action: QueuedAction) => () => sync?.enqueueAction(action);
  return (
    <div>
      <button
        type="button"
        onClick={enqueue({
          kind: "set-occurrence",
          habitId: "h1",
          date: "2026-09-24",
          metCount: 1,
        })}
      >
        Queue occurrence
      </button>
      <button
        type="button"
        onClick={enqueue({
          kind: "set-rest",
          habitId: "h1",
          date: "2026-09-24",
        })}
      >
        Queue rest
      </button>
      <button
        type="button"
        onClick={enqueue({ kind: "complete-task", taskId: "t1" })}
      >
        Queue complete task
      </button>
      <button
        type="button"
        onClick={enqueue({ kind: "complete-task", taskId: "t2" })}
      >
        Queue second task
      </button>
      {sync ? (
        <p>pending in context: {sync.pendingCount}</p>
      ) : (
        <p>no sync context</p>
      )}
    </div>
  );
}

function renderProvider(playerId: string | null = "player-a") {
  return render(
    <SyncProvider playerId={playerId}>
      <EnqueueControls />
    </SyncProvider>,
  );
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  // jsdom here exposes no localStorage; install an in-memory Storage.
  Object.defineProperty(window, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
  });
  setOnline(true);
});

afterEach(() => {
  setOnline(true);
});

describe("SyncProvider offline queue (#7)", () => {
  test("queues while offline, persists per player, and shows the pending count", async () => {
    const user = userEvent.setup();
    setOnline(false);
    renderProvider();
    await user.click(screen.getByRole("button", { name: "Queue occurrence" }));

    expect(mockedSetOccurrence).not.toHaveBeenCalled();
    expect(screen.getByText(/1 change waiting to sync/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Sync now" })).toBeVisible();

    const stored = localStorage.getItem("habiquest-offline-queue:player-a");
    expect(stored).not.toBeNull();
    const entries = JSON.parse(stored!) as Array<{
      action: QueuedAction;
      queuedAt: string;
    }>;
    expect(entries).toHaveLength(1);
    expect(entries[0].action).toEqual({
      kind: "set-occurrence",
      habitId: "h1",
      date: "2026-09-24",
      metCount: 1,
    });
    expect(Number.isNaN(Date.parse(entries[0].queuedAt))).toBe(false);
    expect(localStorage.getItem("habiquest-offline-queue:player-b")).toBeNull();
  });

  test("the online event flushes in order with queuedAt and clears pending", async () => {
    const user = userEvent.setup();
    setOnline(false);
    renderProvider();
    await user.click(screen.getByRole("button", { name: "Queue occurrence" }));
    await user.click(
      screen.getByRole("button", { name: "Queue complete task" }),
    );
    expect(mockedSetOccurrence).not.toHaveBeenCalled();

    fireConnectivity(true);

    await waitFor(() => expect(mockedSetOccurrence).toHaveBeenCalledTimes(1));
    expect(mockedCompleteTask).toHaveBeenCalledTimes(1);
    expect(mockedSetOccurrence).toHaveBeenCalledWith(
      expect.objectContaining({
        habitId: "h1",
        date: "2026-09-24",
        metCount: 1,
        queuedAt: expect.any(String),
      }),
    );
    const order = vi.mocked(mockedSetOccurrence).mock.invocationCallOrder[0];
    const taskOrder = mockedCompleteTask.mock.invocationCallOrder[0];
    expect(order).toBeLessThan(taskOrder);
    await waitFor(() =>
      expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument(),
    );
    expect(localStorage.getItem("habiquest-offline-queue:player-a")).toBe("[]");
  });

  test("manual Sync now flushes queued actions even without an online event", async () => {
    const user = userEvent.setup();
    setOnline(false);
    renderProvider();
    await user.click(
      screen.getByRole("button", { name: "Queue complete task" }),
    );
    await user.click(screen.getByRole("button", { name: "Sync now" }));

    await waitFor(() => expect(mockedCompleteTask).toHaveBeenCalledTimes(1));
    expect(mockedCompleteTask).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "t1", queuedAt: expect.any(String) }),
    );
    await waitFor(() =>
      expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument(),
    );
  });

  test("cross-kind edits to the same day coalesce to the latest action only", async () => {
    const user = userEvent.setup();
    setOnline(false);
    renderProvider();
    await user.click(screen.getByRole("button", { name: "Queue occurrence" }));
    await user.click(screen.getByRole("button", { name: "Queue rest" }));
    await user.click(screen.getByRole("button", { name: "Sync now" }));

    await waitFor(() => expect(mockedSetRest).toHaveBeenCalledTimes(1));
    expect(mockedSetOccurrence).not.toHaveBeenCalled();
    expect(mockedSetRest).toHaveBeenCalledWith(
      expect.objectContaining({ habitId: "h1", date: "2026-09-24" }),
    );
  });

  test("a server rejection stays queued, surfaces an alert, and blocks later actions until retry succeeds", async () => {
    const user = userEvent.setup();
    setOnline(false);
    mockedCompleteTask.mockRejectedValueOnce(
      new Error("Date is outside the correction window"),
    );
    renderProvider();
    await user.click(
      screen.getByRole("button", { name: "Queue complete task" }),
    );
    await user.click(screen.getByRole("button", { name: "Queue second task" }));

    fireConnectivity(true);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Date is outside the correction window");
    // Ordered retries: the second task was not dispatched ahead of the failed one.
    expect(mockedCompleteTask).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/2 changes waiting to sync/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(mockedCompleteTask).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument(),
    );
  });

  test("an error can be dismissed without dropping the queued action", async () => {
    const user = userEvent.setup();
    setOnline(false);
    mockedCompleteTask.mockRejectedValue(new Error("still down"));
    renderProvider();
    await user.click(
      screen.getByRole("button", { name: "Queue complete task" }),
    );
    await user.click(screen.getByRole("button", { name: "Sync now" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("still down");
    await user.click(
      screen.getByRole("button", { name: /dismiss sync error/i }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(/waiting to sync/)).toBeVisible();
  });

  test("another player's queue is not shown or flushed under this player", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      "habiquest-offline-queue:player-b",
      JSON.stringify([
        {
          id: "q-b1",
          queuedAt: "2026-09-24T10:00:00.000Z",
          action: { kind: "complete-task", taskId: "tb" },
        },
      ]),
    );
    setOnline(false);
    const view = renderProvider("player-a");
    await user.click(
      screen.getByRole("button", { name: "Queue complete task" }),
    );
    expect(screen.getByText(/1 change waiting to sync/)).toBeVisible();

    view.rerender(
      <SyncProvider playerId="player-b">
        <EnqueueControls />
      </SyncProvider>,
    );
    expect(screen.getByText(/1 change waiting to sync/)).toBeVisible();
    // Player A's entry remains saved under A's key, untouched.
    const aEntries = JSON.parse(
      localStorage.getItem("habiquest-offline-queue:player-a")!,
    ) as unknown[];
    expect(aEntries).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() =>
      expect(mockedCompleteTask).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: "tb",
          queuedAt: "2026-09-24T10:00:00.000Z",
        }),
      ),
    );
    expect(mockedCompleteTask).not.toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "t1" }),
    );
  });

  test("a queued write made during a flush is not lost", async () => {
    const user = userEvent.setup();
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    mockedCompleteTask.mockImplementation(async ({ taskId }) => {
      if (taskId === "t1") await gate;
    });
    renderProvider();
    await user.click(
      screen.getByRole("button", { name: "Queue complete task" }),
    );
    // Online enqueue starts a flush that blocks on t1.
    await waitFor(() => expect(mockedCompleteTask).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Queue second task" }));
    releaseFirst();

    await waitFor(() => expect(mockedCompleteTask).toHaveBeenCalledTimes(2));
    expect(mockedCompleteTask).toHaveBeenLastCalledWith(
      expect.objectContaining({ taskId: "t2" }),
    );
    await waitFor(() =>
      expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument(),
    );
  });

  test("discarding a permanently rejected change unblocks the tail and resumes sync", async () => {
    const user = userEvent.setup();
    setOnline(false);
    // The occurrence edit is locked (correction-window), the task completion
    // behind it is unrelated and must still sync once the dead edit is discarded.
    mockedSetOccurrence.mockRejectedValue(
      new Error("Date is outside the correction window"),
    );
    renderProvider();
    await user.click(screen.getByRole("button", { name: "Queue occurrence" }));
    await user.click(
      screen.getByRole("button", { name: "Queue complete task" }),
    );

    fireConnectivity(true);
    const alert = await screen.findByRole("alert");
    // The error carries action context, and the tail is wedged behind it.
    expect(alert).toHaveTextContent("2026-09-24");
    expect(alert).toHaveTextContent(/habit|occurrence/i);
    expect(mockedCompleteTask).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: /discard failed change/i }),
    );

    // Tail resumed automatically; the discarded edit is gone for good.
    await waitFor(() => expect(mockedCompleteTask).toHaveBeenCalledTimes(1));
    expect(mockedCompleteTask).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "t1" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument(),
    );
    const stored = JSON.parse(
      localStorage.getItem("habiquest-offline-queue:player-a")!,
    ) as unknown[];
    expect(stored).toEqual([]);
  });

  test("server render reads no storage: hydration starts clean, then pending appears", async () => {
    localStorage.setItem(
      "habiquest-offline-queue:player-a",
      JSON.stringify([
        {
          id: "q-srv",
          queuedAt: "2026-09-24T10:00:00.000Z",
          action: { kind: "complete-task", taskId: "t1" },
        },
      ]),
    );
    setOnline(false);
    const html = renderToString(
      <SyncProvider playerId="player-a">
        <p>board</p>
      </SyncProvider>,
    );
    // No localStorage / navigator read during render — matches hydration.
    expect(html).not.toContain("waiting to sync");
    expect(html).not.toContain("offline");

    renderProvider();
    expect(await screen.findByText(/waiting to sync/)).toBeVisible();
  });

  test("discarding a failed entry while its retry is in flight does not resurrect it or its error", async () => {
    const user = userEvent.setup();
    setOnline(false);
    mockedSetOccurrence.mockRejectedValueOnce(new Error("A1 locked day"));
    renderProvider();

    // A1 fails once so its Discard button is visible.
    await user.click(screen.getByRole("button", { name: "Queue occurrence" }));
    fireConnectivity(true);
    expect(await screen.findByRole("alert")).toHaveTextContent("A1 locked day");

    // Sync now starts a retry for A1 that stays in flight on a deferred promise.
    let rejectInFlight!: (reason: unknown) => void;
    const inFlight = new Promise<void>((_, reject) => {
      rejectInFlight = reject;
    });
    mockedSetOccurrence.mockImplementationOnce(() => inFlight);
    await user.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(mockedSetOccurrence).toHaveBeenCalledTimes(2));

    // Discard A1 while that flush is still in flight.
    await user.click(
      screen.getByRole("button", { name: /discard failed change/i }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("pending in context: 0")).toBeInTheDocument();

    // Reject the in-flight retry: A1 must not come back in state, storage, or alerts.
    await act(async () => {
      rejectInFlight(new Error("A1 rejected late"));
      await inFlight.catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockedSetOccurrence).toHaveBeenCalledTimes(2);
    expect(screen.getByText("pending in context: 0")).toBeInTheDocument();
    expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(localStorage.getItem("habiquest-offline-queue:player-a")).toBe("[]");
  });

  test("discarding A1 while its retry is in flight still flushes queued A2 when the retry rejects", async () => {
    const user = userEvent.setup();
    setOnline(false);
    mockedSetOccurrence.mockRejectedValueOnce(new Error("A1 locked day"));
    renderProvider();

    // A1 (occurrence) and A2 (complete task on t1) target different records.
    await user.click(screen.getByRole("button", { name: "Queue occurrence" }));
    await user.click(
      screen.getByRole("button", { name: "Queue complete task" }),
    );
    expect(screen.getByText("pending in context: 2")).toBeInTheDocument();

    // Initial flush fails on A1, leaving Discard visible and A2 wedged behind it.
    fireConnectivity(true);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("A1 locked day");
    expect(
      screen.getByRole("button", { name: /discard failed change/i }),
    ).toBeVisible();
    expect(mockedCompleteTask).not.toHaveBeenCalled();

    // Sync now starts an A1 retry that stays in flight on a deferred promise.
    let rejectRetry!: (reason: unknown) => void;
    const retryPromise = new Promise<void>((_, reject) => {
      rejectRetry = reject;
    });
    mockedSetOccurrence.mockImplementationOnce(() => retryPromise);
    await user.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(mockedSetOccurrence).toHaveBeenCalledTimes(2));
    expect(mockedCompleteTask).not.toHaveBeenCalled();

    // Discard A1 mid-flight: A1 leaves the queue, A2 is the only pending entry.
    await user.click(
      screen.getByRole("button", { name: /discard failed change/i }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("pending in context: 1")).toBeInTheDocument();

    // Reject the in-flight retry: A1 stays gone and A2 flushes automatically.
    await act(async () => {
      rejectRetry(new Error("A1 rejected late"));
      await retryPromise.catch(() => {});
    });

    await waitFor(() => expect(mockedCompleteTask).toHaveBeenCalledTimes(1));
    expect(mockedCompleteTask).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "t1", queuedAt: expect.any(String) }),
    );
    expect(mockedSetOccurrence).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(screen.getByText("pending in context: 0")).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(localStorage.getItem("habiquest-offline-queue:player-a")).toBe("[]");
  });

  test("a superseding action succeeding clears the stale error of the coalesced entry", async () => {
    const user = userEvent.setup();
    mockedSetOccurrence.mockRejectedValueOnce(new Error("locked day"));
    setOnline(false);
    renderProvider();
    await user.click(screen.getByRole("button", { name: "Queue occurrence" }));
    fireConnectivity(true);
    expect(await screen.findByRole("alert")).toHaveTextContent("locked day");

    // Player re-edits the same day (supersedes the failed entry) and it lands.
    setOnline(false);
    window.dispatchEvent(new Event("offline"));
    await user.click(screen.getByRole("button", { name: "Queue rest" }));
    fireConnectivity(true);

    await waitFor(() => expect(mockedSetRest).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument(),
    );
  });

  test("a failing superseding action replaces the stale alert and discards cleanly", async () => {
    const user = userEvent.setup();
    mockedSetOccurrence.mockRejectedValueOnce(new Error("A1 locked day"));
    mockedSetRest.mockRejectedValueOnce(new Error("A2 locked day"));
    setOnline(false);
    renderProvider();

    // A1 (occurrence) fails and surfaces an alert.
    await user.click(screen.getByRole("button", { name: "Queue occurrence" }));
    fireConnectivity(true);
    const firstAlert = await screen.findByRole("alert");
    expect(firstAlert).toHaveTextContent("A1 locked day");

    // Player supersedes the same habit/day target with A2 (rest), which also fails.
    fireConnectivity(false);
    await user.click(screen.getByRole("button", { name: "Queue rest" }));
    fireConnectivity(true);

    await waitFor(() => expect(mockedSetRest).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));
    const onlyAlert = screen.getByRole("alert");
    expect(onlyAlert).toHaveTextContent("A2 locked day");
    expect(onlyAlert).not.toHaveTextContent("A1 locked day");

    // Discard removes the still-queued A2 and leaves no orphaned A1 alert behind.
    await user.click(
      screen.getByRole("button", { name: /discard failed change/i }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument();
    expect(localStorage.getItem("habiquest-offline-queue:player-a")).toBe("[]");
    expect(mockedSetRest).toHaveBeenCalledTimes(1);
  });

  test("reopening a task dispatches reopenTaskAction with queuedAt", async () => {
    const user = userEvent.setup();
    setOnline(false);
    render(
      <SyncProvider playerId="player-a">
        <ReopenControl />
      </SyncProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Queue reopen" }));
    await user.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(mockedReopenTask).toHaveBeenCalledTimes(1));
    expect(mockedReopenTask).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "t9", queuedAt: expect.any(String) }),
    );
  });
});

function ReopenControl() {
  const sync = useSync();
  return (
    <button
      type="button"
      onClick={() => sync?.enqueueAction({ kind: "reopen-task", taskId: "t9" })}
    >
      Queue reopen
    </button>
  );
}
