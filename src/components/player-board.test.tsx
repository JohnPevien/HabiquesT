import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  completeTaskAction,
  createHabit,
  reopenTaskAction,
  setOccurrence,
  setRest,
} from "@/app/actions";
import { PlayerBoard, type PlayerBoardProps } from "@/components/player-board";
import { SyncProvider } from "@/components/sync-provider";
import type { Habit } from "@/lib/engine";
import { MODES } from "@/lib/modes";

vi.mock("@/app/actions", () => ({
  setOccurrence: vi.fn(async () => {}),
  setRest: vi.fn(async () => {}),
  completeTaskAction: vi.fn(async () => {}),
  reopenTaskAction: vi.fn(async () => {}),
  createHabit: vi.fn(async () => {}),
  createTask: vi.fn(async () => {}),
  updateProfile: vi.fn(async () => {}),
}));

vi.mock("@/components/goal-manager", () => ({
  GoalManager: ({
    goals,
    campaigns,
    todayKey,
    mode,
  }: {
    goals: { title: string }[];
    campaigns: unknown[];
    todayKey: string;
    mode: { goals: string };
  }) => (
    <section aria-label="Goals manager">
      <p>
        {mode.goals}: {goals.map((g) => g.title).join(", ")}
      </p>
      <p>
        campaigns:{campaigns.length} today:{todayKey}
      </p>
    </section>
  ),
}));

vi.mock("@/components/habit-editor", () => ({
  HabitEditor: ({ habit }: { habit: { title: string } }) => (
    <p>Edit habit: {habit.title}</p>
  ),
}));

const TODAY = "2026-09-28"; // a Monday

function habit(overrides: Partial<Habit> & Pick<Habit, "id" | "title">): Habit {
  return {
    tags: ["fitness"],
    effort: "medium",
    schedule: { kind: "daily" },
    createdAt: "2026-09-01",
    ...overrides,
  };
}

const dailyHabit = habit({ id: "h-daily", title: "Stretch" });
const mondayHabit = habit({
  id: "h-mon",
  title: "Monday run",
  schedule: { kind: "weekdays", days: [1] },
});
const tuesdayHabit = habit({
  id: "h-tue",
  title: "Tuesday lift",
  schedule: { kind: "weekdays", days: [2] },
});
const quotaHabit = habit({
  id: "h-quota",
  title: "Practice piano",
  schedule: { kind: "times-per-day", count: 3 },
});
const weeklyHabit = habit({
  id: "h-weekly",
  title: "Swim",
  schedule: { kind: "times-per-week", count: 3 },
});
const archivedHabit = habit({
  id: "h-archived",
  title: "Old habit",
  archivedAt: "2026-09-20",
});

function baseProps(
  overrides: Partial<PlayerBoardProps> = {},
): PlayerBoardProps {
  return {
    mode: MODES.rpg,
    modeId: "rpg",
    theme: "system",
    signedIn: true,
    timezone: "UTC",
    displayName: "Ada",
    playerId: "player-a",
    weekStart: 1,
    campaigns: [],
    goals: [],
    habits: [dailyHabit],
    tasks: [],
    occurrences: [],
    level: 1,
    xpIntoLevel: 0,
    xpForNext: 10,
    windowDays: 7,
    todayKey: TODAY,
    ...overrides,
  };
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

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    value: online,
    configurable: true,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
  });
  setOnline(true);
});

describe("PlayerBoard sharedcontract integration", () => {
  test("goals render through GoalManager with campaigns and todayKey", () => {
    render(
      <PlayerBoard
        {...baseProps({
          goals: [
            {
              id: "g1",
              title: "Run a 10K",
              watchedTags: ["fitness"],
              targetDate: null,
              achievedAt: null,
              score: 50,
              met: 1,
              total: 2,
              restartRecommended: false,
              paceStatus: null,
            },
          ],
          campaigns: [
            {
              id: "c1",
              title: "Autumn",
              lengthDays: 30,
              startAt: "2026-09-01",
              endAt: "2026-10-01",
              status: "active",
            },
          ],
        })}
      />,
    );
    expect(screen.getByRole("region", { name: "Goals manager" })).toBeVisible();
    expect(screen.getByText(/Run a 10K/)).toBeVisible();
    expect(screen.getByText(/campaigns:1/)).toBeVisible();
    // The board no longer renders its own goal-creation form.
    expect(screen.queryByLabelText(/New quest title/i)).not.toBeInTheDocument();
  });

  test("today's plan shows only habits scheduled today; editors cover every non-archived habit", () => {
    render(
      <PlayerBoard
        {...baseProps({
          habits: [
            dailyHabit,
            mondayHabit,
            tuesdayHabit,
            weeklyHabit,
            archivedHabit,
          ],
        })}
      />,
    );
    const plan = screen.getByRole("region", { name: /today's plan/i });
    // Scheduled today (Monday): daily, Monday weekdays, weekly (daily entries).
    expect(plan).toHaveTextContent("Stretch");
    expect(plan).toHaveTextContent("Monday run");
    expect(plan).toHaveTextContent("Swim");
    // Not scheduled today / archived: absent from today's plan.
    expect(plan).not.toHaveTextContent("Tuesday lift");
    expect(plan).not.toHaveTextContent("Old habit");

    // Editors: every non-archived habit, including the unscheduled Tuesday one.
    expect(screen.getByText("Edit habit: Stretch")).toBeVisible();
    expect(screen.getByText("Edit habit: Tuesday lift")).toBeVisible();
    expect(screen.getByText("Edit habit: Swim")).toBeVisible();
    expect(screen.queryByText("Edit habit: Old habit")).not.toBeInTheDocument();
  });

  test("quota habits get count controls that dispatch the day's metCount", async () => {
    const user = userEvent.setup();
    render(<PlayerBoard {...baseProps({ habits: [quotaHabit] })} />);

    expect(screen.getByText("0 of 3")).toBeVisible();
    const decrease = screen.getByRole("button", {
      name: "Decrease Practice piano count",
    });
    expect(decrease).toBeDisabled();
    await user.click(
      screen.getByRole("button", { name: "Increase Practice piano count" }),
    );
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-quota",
        date: TODAY,
        metCount: 1,
      }),
    );
  });

  test("simple habits toggle with mark done and rest dispatches setRest", async () => {
    const user = userEvent.setup();
    render(<PlayerBoard {...baseProps()} />);

    await user.click(
      screen.getByRole("button", { name: "Stretch — mark done" }),
    );
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-daily",
        date: TODAY,
        metCount: 1,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Mark Stretch as rest today" }),
    );
    await waitFor(() =>
      expect(vi.mocked(setRest)).toHaveBeenCalledWith({
        habitId: "h-daily",
        date: TODAY,
      }),
    );
  });

  test("done habits read undo, and clicking undoes to 0", async () => {
    const user = userEvent.setup();
    render(
      <PlayerBoard
        {...baseProps({
          occurrences: [
            {
              id: "o1",
              habitId: "h-daily",
              date: TODAY,
              metCount: 1,
              targetCount: 1,
              isRest: false,
              status: "met",
              xpAwarded: false,
            },
          ],
        })}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Stretch — undo" }));
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-daily",
        date: TODAY,
        metCount: 0,
      }),
    );
  });

  test("rest days read undo rest and clear the rest", async () => {
    const user = userEvent.setup();
    render(
      <PlayerBoard
        {...baseProps({
          occurrences: [
            {
              id: "o2",
              habitId: "h-daily",
              date: TODAY,
              metCount: null,
              targetCount: 1,
              isRest: true,
              status: "rest",
              xpAwarded: false,
            },
          ],
        })}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Stretch — undo rest" }),
    );
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-daily",
        date: TODAY,
        metCount: 0,
      }),
    );
  });

  test("quota habits on a rest day offer Undo rest instead of disabled counters", async () => {
    const user = userEvent.setup();
    render(
      <PlayerBoard
        {...baseProps({
          habits: [quotaHabit],
          occurrences: [
            {
              id: "o3",
              habitId: "h-quota",
              date: TODAY,
              metCount: null,
              targetCount: 3,
              isRest: true,
              status: "rest",
              xpAwarded: false,
            },
          ],
        })}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Increase Practice piano count" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Undo rest for Practice piano" }),
    );
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-quota",
        date: TODAY,
        metCount: 0,
      }),
    );
  });

  test("tasks complete and reopen through the server actions", async () => {
    const user = userEvent.setup();
    render(
      <PlayerBoard
        {...baseProps({
          tasks: [
            {
              id: "t-open",
              title: "Book race",
              tags: ["fitness"],
              effort: "small",
              dueDate: null,
              completedAt: null,
            },
            {
              id: "t-done",
              title: "Buy shoes",
              tags: ["fitness"],
              effort: "small",
              dueDate: null,
              completedAt: "2026-09-27T10:00:00.000Z",
            },
          ],
        })}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Complete Book race" }),
    );
    await waitFor(() =>
      expect(vi.mocked(completeTaskAction)).toHaveBeenCalledWith({
        taskId: "t-open",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Reopen Buy shoes" }));
    await waitFor(() =>
      expect(vi.mocked(reopenTaskAction)).toHaveBeenCalledWith({
        taskId: "t-done",
      }),
    );
  });

  test("habit creation form still creates a habit", async () => {
    const user = userEvent.setup();
    render(<PlayerBoard {...baseProps()} />);
    await user.type(screen.getByLabelText(/New habit title/i), "Read #books");
    await user.click(screen.getByRole("button", { name: "Add habit" }));
    await waitFor(() =>
      expect(vi.mocked(createHabit)).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Read", tags: ["books"] }),
      ),
    );
  });

  test("a level increase from the server announces with mode copy, once", () => {
    const view = render(<PlayerBoard {...baseProps({ level: 1 })} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    view.rerender(<PlayerBoard {...baseProps({ level: 2 })} />);
    expect(
      screen.getByText("Renown 2 — the guild marks your name."),
    ).toBeVisible();
  });
});

describe("PlayerBoard offline pending reflection (#7)", () => {
  test("offline quota edits stay visible, toggle again, coalesce, then flush on reconnect", async () => {
    const user = userEvent.setup();
    setOnline(false);
    render(
      <SyncProvider playerId="player-a">
        <PlayerBoard {...baseProps({ habits: [quotaHabit] })} />
      </SyncProvider>,
    );
    const increase = () =>
      screen.getByRole("button", { name: "Increase Practice piano count" });
    const decrease = () =>
      screen.getByRole("button", { name: "Decrease Practice piano count" });

    await user.click(increase());
    expect(screen.getByText("1 of 3")).toBeVisible();
    expect(vi.mocked(setOccurrence)).not.toHaveBeenCalled();
    expect(screen.getByText(/waiting to sync/)).toBeVisible();

    await user.click(increase());
    expect(screen.getByText("2 of 3")).toBeVisible();
    await user.click(decrease());
    expect(screen.getByText("1 of 3")).toBeVisible();

    setOnline(true);
    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledTimes(1),
    );
    expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith(
      expect.objectContaining({
        habitId: "h-quota",
        date: TODAY,
        metCount: 1,
        queuedAt: expect.any(String),
      }),
    );
  });

  test("offline task completion is reflected and can be toggled back before reconnect", async () => {
    const user = userEvent.setup();
    setOnline(false);
    render(
      <SyncProvider playerId="player-a">
        <PlayerBoard
          {...baseProps({
            tasks: [
              {
                id: "t1",
                title: "Book race",
                tags: ["fitness"],
                effort: "small",
                dueDate: null,
                completedAt: null,
              },
            ],
          })}
        />
      </SyncProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "Complete Book race" }),
    );
    // Reflected immediately from the pending queue.
    expect(
      screen.getByRole("button", { name: "Reopen Book race" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Reopen Book race" }));
    expect(
      screen.getByRole("button", { name: "Complete Book race" }),
    ).toBeVisible();
    expect(vi.mocked(completeTaskAction)).not.toHaveBeenCalled();

    setOnline(true);
    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(vi.mocked(reopenTaskAction)).toHaveBeenCalledTimes(1),
    );
    expect(vi.mocked(completeTaskAction)).not.toHaveBeenCalled();
  });

  test("switching player drops the previous player's pending reflection", async () => {
    const user = userEvent.setup();
    setOnline(false);
    const board = (playerId: string) => (
      <PlayerBoard
        {...baseProps({
          playerId,
          habits: [quotaHabit],
          tasks: [
            {
              id: "t1",
              title: "Book race",
              tags: ["fitness"],
              effort: "small",
              dueDate: null,
              completedAt: null,
            },
          ],
        })}
      />
    );
    const view = render(
      <SyncProvider playerId="player-a">{board("player-a")}</SyncProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "Increase Practice piano count" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Complete Book race" }),
    );
    expect(screen.getByText("1 of 3")).toBeVisible();

    view.rerender(
      <SyncProvider playerId="player-b">{board("player-b")}</SyncProvider>,
    );
    // No leak: B sees a clean board; A's writes stay in A's storage.
    expect(screen.getByText("0 of 3")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Complete Book race" }),
    ).toBeVisible();
    expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument();
    expect(localStorage.getItem("habiquest-offline-queue:player-a")).toContain(
      "h-quota",
    );
  });
});
