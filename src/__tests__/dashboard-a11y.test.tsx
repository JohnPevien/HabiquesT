import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { describe, expect, test, vi } from "vitest";

import { AccountSection } from "@/components/account-section";
import { CalendarPanel } from "@/components/calendar-panel";
import { SetupWizard } from "@/components/setup-wizard";
import { PlayerBoard, type PlayerBoardProps } from "@/components/player-board";
import { SyncProvider } from "@/components/sync-provider";
import type { Campaign, Habit, Occurrence } from "@/lib/engine";
import { MODES } from "@/lib/modes";
import type { ProfileSettings } from "@/lib/profile-settings";

/**
 * Real axe-core checks over a realistic signed-in dashboard, in jsdom.
 *
 * This complements the live Playwright axe scans (e2e/a11y.spec.ts,
 * e2e/signed-in.spec.ts): CI runs these without credentials or a browser.
 * jsdom has no layout or painted colors, so rules that need them (e.g.
 * color-contrast) report *incomplete* rather than violations here — full
 * visual checks stay with the live specs. Nothing is suppressed: any
 * violation axe finds in the rendered DOM fails the test.
 *
 * Only session/network/server-action boundaries are mocked; every
 * component under test (board, goal manager, habit editors, account
 * settings, calendar, sync banner) renders for real.
 */

vi.mock("@/app/actions", () => ({
  achieveGoal: vi.fn(async () => {}),
  archiveCampaign: vi.fn(async () => {}),
  archiveHabit: vi.fn(async () => {}),
  completeCampaign: vi.fn(async () => {}),
  completeSetup: vi.fn(async () => ({})),
  completeTaskAction: vi.fn(async () => {}),
  createCampaign: vi.fn(async () => {}),
  createGoal: vi.fn(async () => {}),
  createHabit: vi.fn(async () => {}),
  createTask: vi.fn(async () => {}),
  deleteGoal: vi.fn(async () => {}),
  extendCampaign: vi.fn(async () => {}),
  reopenTaskAction: vi.fn(async () => {}),
  setOccurrence: vi.fn(async () => {}),
  setRest: vi.fn(async () => {}),
  updateGoal: vi.fn(async () => {}),
  updateHabit: vi.fn(async () => {}),
  updateProfile: vi.fn(async () => {}),
}));

vi.mock("@/app/account-actions", () => ({
  deleteAccount: vi.fn(async () => {}),
  exportPlayerData: vi.fn(async () => ({
    goals: [],
    habits: [],
    tasks: [],
    occurrences: [],
    campaigns: [],
  })),
}));

vi.mock("@/lib/auth/client", () => ({
  authClient: { signOut: vi.fn(async () => ({ error: null })) },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

const TODAY = "2026-09-28"; // a Monday; also the calendar's last day

// The 28-day trend window ending on TODAY (2026-09-01 … 2026-09-28).
const DAY_KEYS = Array.from(
  { length: 28 },
  (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`,
);

const SETTINGS: ProfileSettings = {
  displayName: "Ada Lovelace",
  timezone: "America/New_York",
  weekStart: 1,
  theme: "system",
};

const CAMPAIGN: Campaign = {
  id: "c-autumn",
  title: "Autumn Campaign",
  lengthDays: 90,
  startAt: "2026-09-01",
  endAt: "2026-11-30",
  status: "active",
};

const HABITS: Habit[] = [
  {
    id: "h-stretch",
    title: "Morning stretch",
    tags: ["fitness"],
    effort: "small",
    schedule: { kind: "daily" },
    createdAt: "2026-09-01",
  },
  {
    id: "h-run",
    title: "Evening run",
    tags: ["fitness"],
    effort: "medium",
    schedule: { kind: "weekdays", days: [1, 3, 5] },
    createdAt: "2026-09-01",
  },
  {
    id: "h-swim",
    title: "Swim",
    tags: ["fitness", "health"],
    effort: "major",
    schedule: { kind: "times-per-week", count: 3 },
    createdAt: "2026-09-01",
  },
  {
    id: "h-journal",
    title: "Old journaling",
    tags: ["mind"],
    effort: "small",
    schedule: { kind: "daily" },
    archivedAt: "2026-09-20",
    createdAt: "2026-08-01",
  },
];

const OCCURRENCES: Occurrence[] = [
  {
    id: "o-stretch-today",
    habitId: "h-stretch",
    date: TODAY,
    metCount: 1,
    targetCount: 1,
    isRest: false,
    status: "met",
    xpAwarded: true,
  },
  {
    id: "o-stretch-yesterday",
    habitId: "h-stretch",
    date: "2026-09-27",
    metCount: 0,
    targetCount: 1,
    isRest: false,
    status: "missed",
    xpAwarded: false,
  },
  {
    id: "o-run-monday",
    habitId: "h-run",
    date: "2026-09-21",
    metCount: null,
    targetCount: 1,
    isRest: true,
    status: "rest",
    xpAwarded: false,
  },
];

function boardProps(): PlayerBoardProps {
  return {
    mode: MODES.rpg,
    modeId: "rpg",
    theme: SETTINGS.theme,
    signedIn: true,
    timezone: SETTINGS.timezone,
    displayName: SETTINGS.displayName,
    playerId: "player-a",
    weekStart: SETTINGS.weekStart,
    campaigns: [CAMPAIGN],
    goals: [
      {
        id: "g-10k",
        title: "Run a 10K",
        watchedTags: ["fitness"],
        targetDate: "2026-12-06",
        achievedAt: null,
        score: 57,
        met: 4,
        total: 7,
        restartRecommended: false,
        paceStatus: "on-pace",
        metric: { target: 10, current: 4.2, unit: "km" },
        campaignId: CAMPAIGN.id,
      },
    ],
    habits: HABITS,
    tasks: [
      {
        id: "t-shoes",
        title: "Buy running shoes",
        tags: ["fitness"],
        effort: "medium",
        dueDate: "2026-09-30",
        completedAt: null,
      },
      {
        id: "t-route",
        title: "Plan a 5K route",
        tags: ["fitness"],
        effort: "small",
        dueDate: "2026-09-25",
        completedAt: "2026-09-25",
      },
    ],
    occurrences: OCCURRENCES,
    level: 2,
    xpIntoLevel: 4,
    xpForNext: 25,
    windowDays: 7,
    todayKey: TODAY,
  };
}

/** The signed-in dashboard exactly as page.tsx composes it (minus wizard). */
function renderDashboard() {
  return render(
    <SyncProvider playerId="player-a">
      <PlayerBoard {...boardProps()} />
      <AccountSection settings={SETTINGS} />
      <CalendarPanel
        habits={HABITS}
        occurrences={OCCURRENCES}
        timezone={SETTINGS.timezone}
        dayKeys={DAY_KEYS}
        todayKey={TODAY}
        weekStart={SETTINGS.weekStart}
      />
    </SyncProvider>,
  );
}

async function expectNoAxeViolations(container: HTMLElement) {
  const results = await axe.run(container);

  const violations = results.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help} — ${v.nodes.length} node(s): ` +
      v.nodes.map((n) => n.target.join(" ")).join("; "),
  );
  expect(violations).toEqual([]);
}

describe("signed-in dashboard (jsdom fixture)", () => {
  test("renders the populated dashboard and settings controls", () => {
    renderDashboard();

    // Board: player heading, goal + campaign, today's plan.
    expect(
      screen.getByRole("heading", { level: 1, name: /Ada Lovelace/ }),
    ).toBeVisible();
    expect(screen.getByText("Run a 10K")).toBeVisible();
    expect(screen.getAllByText(/Autumn Campaign/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Morning stretch").length).toBeGreaterThan(0);

    // Account settings: every control present with its fixture value.
    expect(screen.getByRole("heading", { name: "Account" })).toBeVisible();
    expect(screen.getByLabelText(/display name/i)).toHaveValue(
      SETTINGS.displayName,
    );
    expect(screen.getByLabelText(/time\s?zone/i)).toHaveValue(
      SETTINGS.timezone,
    );
    expect(screen.getByLabelText(/^monday$/i)).toBeChecked();
    expect(screen.getByLabelText(/^system$/i)).toBeChecked();
    expect(
      screen.getByRole("button", { name: /download export/i }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: /delete permanently/i }),
    ).toBeDisabled();
  });

  test("has no axe violations", async () => {
    const { container } = renderDashboard();

    await expectNoAxeViolations(container);
  });

  test("has no axe violations with habit archive confirmation, habit edit and goal edit open", async () => {
    const user = userEvent.setup();
    const { container } = renderDashboard();

    await user.click(
      screen.getByRole("button", { name: "Archive Evening run" }),
    );
    expect(
      screen.getByRole("group", { name: "Confirm archiving Evening run" }),
    ).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: "Edit Morning stretch" }),
    );
    expect(
      screen.getByRole("form", { name: "Edit habit Morning stretch" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Edit Run a 10K" }));
    expect(
      screen.getByRole("button", { name: "Save changes to Run a 10K" }),
    ).toBeVisible();

    await expectNoAxeViolations(container);
  });
});

describe("signed-in first-run SetupWizard (jsdom fixture)", () => {
  test("has no axe violations on any of the 4 steps", async () => {
    const user = userEvent.setup();
    const { container } = render(<SetupWizard />);

    expect(screen.getByText("Step 1 of 4 — choose your world")).toBeVisible();
    await expectNoAxeViolations(container);

    await user.click(
      screen.getByRole("button", { name: "Enter Ember Campaign" }),
    );
    expect(
      await screen.findByText("Step 2 of 4 — pick a campaign"),
    ).toBeVisible();
    await expectNoAxeViolations(container);

    await user.click(
      screen.getByRole("button", { name: "Skip campaign for now" }),
    );
    expect(screen.getByText("Step 3 of 4 — name one goal")).toBeVisible();
    await expectNoAxeViolations(container);

    await user.type(
      screen.getByLabelText(/what do you want to achieve/i),
      "Run a 10K",
    );
    await user.click(
      screen.getByRole("button", { name: "Continue to action step" }),
    );
    expect(screen.getByText("Step 4 of 4 — add one action")).toBeVisible();
    await expectNoAxeViolations(container);
  });
});
