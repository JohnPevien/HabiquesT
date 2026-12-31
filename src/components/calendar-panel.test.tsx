import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { setOccurrence, setRest } from "@/app/actions";
import {
  CalendarPanel,
  type CalendarPanelProps,
} from "@/components/calendar-panel";
import { SyncProvider } from "@/components/sync-provider";
import type { Habit, Occurrence } from "@/lib/engine";
import { addLocalDays, weekStartDayKey } from "@/lib/local-time";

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
const weeklyHabit = habit({
  id: "h-weekly",
  title: "Swim",
  schedule: { kind: "times-per-week", count: 3 },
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

describe("CalendarPanel history accessibility and weekly cells", () => {
  test("heatmap cells are not tab stops; per-habit history details carry the statuses", async () => {
    const user = userEvent.setup();
    render(
      <CalendarPanel
        {...baseProps({
          habits: [dailyHabit, unscheduledHabit, weeklyHabit],
          occurrences: [
            occ({
              habitId: "h-weekly",
              date: YESTERDAY,
              metCount: 1,
              targetCount: 3,
              status: "partial",
            }),
          ],
        })}
      />,
    );
    // No per-cell buttons inside the heatmap table (28 tab stops avoided).
    const table = screen.getByRole("table");
    expect(within(table).queryAllByRole("button")).toHaveLength(0);

    // Read-only history detail per habit exposes text statuses once opened.
    await user.click(screen.getByText("Stretch — last 2 days"));
    expect(screen.getByText(new RegExp(`${YESTERDAY}: missed`))).toBeVisible();
    await user.click(screen.getByText("Pub quiz — last 2 days"));
    expect(
      screen.getByText(new RegExp(`${YESTERDAY}: not scheduled`)),
    ).toBeVisible();
    // Weekly: an empty day is "no entry", a positive entry is a logged
    // count — never a red daily miss or partial daily quota.
    await user.click(screen.getByText("Swim — last 2 days"));
    expect(screen.getByText(new RegExp(`${TODAY}: no entry`))).toBeVisible();
    expect(
      screen.getByText(new RegExp(`${YESTERDAY}: logged 1`)),
    ).toBeVisible();
    expect(screen.queryByText(/partially done/)).not.toBeInTheDocument();
  });

  test("day picker selects a correction-window day for the detail", async () => {
    const user = userEvent.setup();
    render(<CalendarPanel {...baseProps()} />);
    expect(
      screen.queryByRole("button", { name: `Mark Stretch on ${YESTERDAY}` }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: YESTERDAY }));
    expect(
      screen.getByRole("button", { name: `Mark Stretch on ${YESTERDAY}` }),
    ).toBeVisible();
  });

  test("weekly detail shows logged count and aggregated week progress, not a daily miss", async () => {
    const user = userEvent.setup();
    const weekStart = weekStartDayKey(TODAY, 1);
    const entries = new Map<string, number>();
    entries.set(weekStart, 1);
    entries.set(TODAY, 1);
    const occurrences = [...entries.entries()].map(([date, metCount]) =>
      occ({
        habitId: "h-weekly",
        date,
        metCount,
        targetCount: 3,
        status: "partial",
      }),
    );
    const weekTotal = [...entries.values()].reduce((a, b) => a + b, 0);
    render(
      <CalendarPanel
        {...baseProps({
          habits: [weeklyHabit],
          occurrences,
          weekStart: 1,
        })}
      />,
    );
    expect(screen.getByText(`Logged 1`)).toBeVisible();
    expect(screen.getByText(`${weekTotal} of 3 this week`)).toBeVisible();
    expect(screen.queryByText("Missed")).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: `Increase Swim count on ${TODAY}`,
      }),
    );
    await waitFor(() =>
      expect(vi.mocked(setOccurrence)).toHaveBeenCalledWith({
        habitId: "h-weekly",
        date: TODAY,
        metCount: 2,
      }),
    );
  });

  test("weekly habit created today renders yesterday as not scheduled in history", async () => {
    const user = userEvent.setup();
    const newWeeklyHabit = habit({
      id: "h-weekly-new",
      title: "Row",
      schedule: { kind: "times-per-week", count: 3 },
      createdAt: TODAY,
    });
    render(<CalendarPanel {...baseProps({ habits: [newWeeklyHabit] })} />);
    await user.click(screen.getByText("Row — last 2 days"));
    expect(
      screen.getByText(new RegExp(`${YESTERDAY}: not scheduled`)),
    ).toBeVisible();
    expect(
      screen.queryByText(new RegExp(`${YESTERDAY}: no entry`)),
    ).not.toBeInTheDocument();
  });

  test("weekStart 0 vs 1 buckets weekly progress by the passed week start", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-27T15:00:00Z"));
      const sundayWeeklyHabit = habit({
        id: "h-weekly-sunday",
        title: "Swim",
        schedule: { kind: "times-per-week", count: 3 },
        createdAt: "2026-09-01",
      });
      const occurrences = [
        occ({
          habitId: "h-weekly-sunday",
          date: "2026-09-26",
          metCount: 1,
          targetCount: 3,
          status: "partial",
        }),
        occ({
          habitId: "h-weekly-sunday",
          date: "2026-09-27",
          metCount: 1,
          targetCount: 3,
          status: "partial",
        }),
      ];
      const sharedProps: CalendarPanelProps = {
        habits: [sundayWeeklyHabit],
        occurrences,
        timezone: "UTC",
        dayKeys: ["2026-09-26", "2026-09-27"],
        todayKey: "2026-09-27",
      };

      const mondayStart = render(
        <CalendarPanel {...sharedProps} weekStart={1} />,
      );
      expect(screen.getByText("2 of 3 this week")).toBeVisible();
      mondayStart.unmount();

      render(<CalendarPanel {...sharedProps} weekStart={0} />);
      expect(screen.getByText("1 of 3 this week")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  test("selecting a previous-week day labels weekly progress as that week, not this week", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-09-28T12:00:00Z")); // Monday
      const user = userEvent.setup();
      const sunday = "2026-09-27";
      render(
        <CalendarPanel
          {...baseProps({
            habits: [weeklyHabit],
            todayKey: "2026-09-28",
            weekStart: 1,
            dayKeys: ["2026-09-26", sunday, "2026-09-28"],
            occurrences: [
              occ({
                habitId: "h-weekly",
                date: sunday,
                metCount: 2,
                targetCount: 3,
                status: "partial",
              }),
            ],
          })}
        />,
      );

      await user.click(screen.getByRole("button", { name: sunday }));

      expect(screen.getByText("2 of 3 that week")).toBeVisible();
      expect(screen.queryByText(/of 3 this week/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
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
