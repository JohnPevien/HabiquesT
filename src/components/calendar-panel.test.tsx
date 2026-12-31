import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { setOccurrence, setRest } from "@/app/actions";
import {
  CalendarPanel,
  type CalendarPanelProps,
} from "@/components/calendar-panel";
import { SyncProvider } from "@/components/sync-provider";
import type { Habit, Occurrence } from "@/lib/engine";
import { addLocalDays } from "@/lib/local-time";

vi.mock("@/app/actions", () => ({
  setOccurrence: vi.fn(async () => {}),
  setRest: vi.fn(async () => {}),
  completeTaskAction: vi.fn(async () => {}),
  reopenTaskAction: vi.fn(async () => {}),
}));

const TIMEZONE = "UTC";
const TODAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIMEZONE,
  calendar: "iso8601",
}).format(new Date());
const YESTERDAY = addLocalDays(new Date(), -1, TIMEZONE);
const todayWeekday = new Date(`${TODAY}T00:00:00Z`).getUTCDay();

function habit(overrides: Partial<Habit> & Pick<Habit, "id" | "title">): Habit {
  return {
    tags: ["fitness"],
    effort: "medium",
    schedule: { kind: "daily" },
    createdAt: "2026-01-01",
    ...overrides,
  };
}

const dailyHabit = habit({ id: "h-daily", title: "Stretch" });
const quotaHabit = habit({
  id: "h-quota",
  title: "Practice piano",
  schedule: { kind: "times-per-day", count: 3 },
});
const unscheduledHabit = habit({
  id: "h-unscheduled",
  title: "Pub quiz",
  schedule: {
    kind: "weekdays",
    days: [((todayWeekday + 1) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6],
  },
});
const archivedHabit = habit({
  id: "h-archived",
  title: "Old habit",
  archivedAt: TODAY,
});

function occ(
  overrides: Partial<Occurrence> & Pick<Occurrence, "habitId" | "date">,
): Occurrence {
  return {
    id: `occ-${overrides.habitId}-${overrides.date}`,
    metCount: 1,
    targetCount: 1,
    isRest: false,
    status: "met",
    xpAwarded: false,
    ...overrides,
  };
}

function baseProps(
  overrides: Partial<CalendarPanelProps> = {},
): CalendarPanelProps {
  return {
    habits: [dailyHabit],
    occurrences: [],
    timezone: TIMEZONE,
    dayKeys: [YESTERDAY, TODAY],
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

describe("CalendarPanel archived history and scheduling", () => {
  test("archived habits keep heatmap history but get no new edits from their archive day", () => {
    render(
      <CalendarPanel
        {...baseProps({
          habits: [dailyHabit, archivedHabit, unscheduledHabit],
          occurrences: [
            occ({ habitId: "h-archived", date: YESTERDAY, metCount: 1 }),
          ],
        })}
      />,
    );
    // Heatmap row keeps the archived habit (history) …
    expect(screen.getAllByText("Old habit")).toHaveLength(1);
    expect(screen.getAllByText("Pub quiz")).toHaveLength(1);
    // … but today's detail lists only habits scheduled today, archiving excluded.
    expect(
      screen.queryByRole("button", {
        name: `Mark Old habit on ${TODAY}`,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: new RegExp(`Pub quiz on ${TODAY}`),
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: new RegExp(`Stretch on ${TODAY}`) }),
    ).toBeVisible();
  });

  test("scheduled habits edit through setOccurrence and setRest", async () => {
    const user = userEvent.setup();
    render(<CalendarPanel {...baseProps()} />);

    await user.click(
      screen.getByRole("button", { name: `Mark Stretch on ${TODAY}` }),
    );
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-daily",
        date: TODAY,
        metCount: 1,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: `Mark Stretch as rest on ${TODAY}` }),
    );
    await waitFor(() =>
      expect(vi.mocked(setRest)).toHaveBeenCalledWith({
        habitId: "h-daily",
        date: TODAY,
      }),
    );
  });

  test("quota habits show count controls in the day detail", async () => {
    const user = userEvent.setup();
    render(
      <CalendarPanel
        {...baseProps({
          habits: [quotaHabit],
          occurrences: [
            occ({
              habitId: "h-quota",
              date: TODAY,
              metCount: 1,
              targetCount: 3,
              status: "partial",
            }),
          ],
        })}
      />,
    );
    expect(screen.getByText("1 of 3")).toBeVisible();
    await user.click(
      screen.getByRole("button", {
        name: `Increase Practice piano count on ${TODAY}`,
      }),
    );
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-quota",
        date: TODAY,
        metCount: 2,
      }),
    );
  });
});

describe("CalendarPanel missed cells and rest undo", () => {
  test("closed scheduled days without an entry read missed; unscheduled read not scheduled", () => {
    render(
      <CalendarPanel
        {...baseProps({ habits: [dailyHabit, unscheduledHabit] })}
      />,
    );
    expect(
      screen.getByRole("button", {
        name: new RegExp(`Stretch — ${YESTERDAY}: missed`),
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: new RegExp(`Pub quiz — ${YESTERDAY}: not scheduled`),
      }),
    ).toBeVisible();
    // Today is still open for a scheduled habit with no entry.
    expect(
      screen.getByRole("button", {
        name: new RegExp(`Stretch — ${TODAY}: pending today`),
      }),
    ).toBeVisible();
  });

  test("quota rest days offer Undo rest in the day detail", async () => {
    const user = userEvent.setup();
    render(
      <CalendarPanel
        {...baseProps({
          habits: [quotaHabit],
          occurrences: [
            occ({
              habitId: "h-quota",
              date: TODAY,
              metCount: null,
              targetCount: 3,
              isRest: true,
              status: "rest",
            }),
          ],
        })}
      />,
    );
    expect(
      screen.queryByRole("button", {
        name: `Increase Practice piano count on ${TODAY}`,
      }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: `Undo rest for Practice piano on ${TODAY}`,
      }),
    );
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-quota",
        date: TODAY,
        metCount: 0,
      }),
    );
  });

  test("simple rest days read undo rest and clear to 0, done days read Undo", async () => {
    const user = userEvent.setup();
    const view = render(
      <CalendarPanel
        {...baseProps({
          occurrences: [
            occ({
              habitId: "h-daily",
              date: TODAY,
              metCount: null,
              targetCount: 1,
              isRest: true,
              status: "rest",
            }),
          ],
        })}
      />,
    );
    await user.click(
      screen.getByRole("button", {
        name: `Undo rest for Stretch on ${TODAY}`,
      }),
    );
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-daily",
        date: TODAY,
        metCount: 0,
      }),
    );
    view.unmount();

    render(
      <CalendarPanel
        {...baseProps({
          occurrences: [occ({ habitId: "h-daily", date: TODAY, metCount: 1 })],
        })}
      />,
    );
    expect(
      screen.getByRole("button", { name: `Undo Stretch on ${TODAY}` }),
    ).toBeVisible();
  });
});

describe("CalendarPanel offline edits (#7)", () => {
  test("pending calendar edits reflect immediately, toggle again, and flush on reconnect", async () => {
    const user = userEvent.setup();
    setOnline(false);
    render(
      <SyncProvider playerId="player-a">
        <CalendarPanel {...baseProps()} />
      </SyncProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: `Mark Stretch on ${TODAY}` }),
    );
    expect(screen.getByText("Done")).toBeVisible();
    expect(vi.mocked(setOccurrence)).not.toHaveBeenCalled();
    expect(screen.getByText(/waiting to sync/)).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: `Undo Stretch on ${TODAY}` }),
    );
    expect(screen.getByText("Missed")).toBeVisible();

    setOnline(true);
    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledTimes(1),
    );
    expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith(
      expect.objectContaining({
        habitId: "h-daily",
        date: TODAY,
        metCount: 0,
        queuedAt: expect.any(String),
      }),
    );
  });
});
