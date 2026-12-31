import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  achieveGoal,
  archiveCampaign,
  completeCampaign,
  createCampaign,
  createGoal,
  deleteGoal,
  extendCampaign,
  updateGoal,
} from "@/app/actions";
import { GoalManager } from "@/components/goal-manager";
import type { Campaign } from "@/lib/engine";
import { MODES } from "@/lib/modes";

vi.mock("@/app/actions", () => ({
  achieveGoal: vi.fn(async () => undefined),
  archiveCampaign: vi.fn(async () => undefined),
  completeCampaign: vi.fn(async () => undefined),
  createCampaign: vi.fn(async () => ({ id: "camp-new" })),
  createGoal: vi.fn(async () => ({ id: "goal-new" })),
  deleteGoal: vi.fn(async () => undefined),
  extendCampaign: vi.fn(async () => undefined),
  updateGoal: vi.fn(async () => undefined),
}));

const TODAY = "2026-06-15";

const CAMPAIGNS: Campaign[] = [
  {
    id: "camp-active",
    title: "Spring Push",
    lengthDays: 90,
    startAt: "2026-04-01",
    endAt: "2026-06-30",
    status: "active",
  },
  {
    id: "camp-ended",
    title: "Winter Base",
    lengthDays: 30,
    startAt: "2026-01-01",
    endAt: "2026-01-30",
    status: "ended",
  },
  {
    // endAt is the first excluded day: ending today means already ended.
    id: "camp-today",
    title: "Final Day",
    lengthDays: 30,
    startAt: "2026-05-17",
    endAt: TODAY,
    status: "active",
  },
  {
    id: "camp-archived",
    title: "Old Arc",
    lengthDays: 60,
    startAt: "2025-01-01",
    endAt: "2025-03-01",
    status: "archived",
  },
];

const GOALS = [
  {
    id: "goal-1",
    title: "Run a 10K",
    watchedTags: ["fitness"],
    targetDate: "2026-12-31",
    achievedAt: null,
    score: 71,
    met: 5,
    total: 7,
    restartRecommended: false,
    paceStatus: "on-pace" as const,
    metric: { target: 12, current: 3, unit: "books" },
    campaignId: "camp-active",
  },
  {
    id: "goal-2",
    title: "Read more",
    watchedTags: ["reading"],
    targetDate: null,
    achievedAt: "2026-06-01T09:00:00.000Z",
    score: 100,
    met: 4,
    total: 4,
    restartRecommended: false,
    paceStatus: "ahead" as const,
    campaignId: "camp-ended",
  },
  {
    id: "goal-3",
    title: "Meditate",
    watchedTags: ["calm"],
    targetDate: null,
    achievedAt: null,
    score: null,
    met: 0,
    total: 0,
    restartRecommended: false,
    paceStatus: null,
  },
  {
    id: "goal-4",
    title: "Stretch daily",
    watchedTags: ["mobility"],
    targetDate: "2026-07-01",
    achievedAt: null,
    score: null,
    met: 0,
    total: 0,
    restartRecommended: false,
    paceStatus: null,
  },
];

function renderManager() {
  return render(
    <GoalManager
      goals={GOALS}
      campaigns={CAMPAIGNS}
      todayKey={TODAY}
      mode={MODES.rpg}
    />,
  );
}

function goalCard(title: string) {
  const heading = screen.getByText(title);
  const card = heading.closest("li");
  if (!card) throw new Error(`goal card not found for ${title}`);
  return within(card);
}

function campaignCard(title: string) {
  const heading = screen.getByRole("heading", { name: title });
  const card = heading.closest("li");
  if (!card) throw new Error(`campaign card not found for ${title}`);
  return within(card);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GoalManager rendering", () => {
  test("shows mode goals heading, scores, pace, metric, campaign, achieved distinctly", () => {
    renderManager();
    expect(screen.getByRole("heading", { name: "Quests" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Campaigns" }),
    ).toBeInTheDocument();

    const run = goalCard("Run a 10K");
    expect(run.getByText("71%")).toBeInTheDocument();
    expect(run.getByText(/5 of 7 planned periods/)).toBeInTheDocument();
    expect(run.getByText("On pace")).toBeInTheDocument();
    expect(run.getByText(/3 of 12 books/)).toBeInTheDocument();
    expect(run.getByText(/Spring Push/)).toBeInTheDocument();
    expect(run.getByText(/until 2026-12-31/)).toBeInTheDocument();

    const read = goalCard("Read more");
    expect(read.getByText("Achieved")).toBeInTheDocument();
    expect(
      read.queryByRole("button", { name: /mark .* achieved/i }),
    ).not.toBeInTheDocument();
    expect(read.queryByText("Ahead")).not.toBeInTheDocument();

    expect(screen.getAllByText(/No score yet/).length).toBeGreaterThan(0);
  });

  test("an achieved goal with score null shows the achieved note and not No score yet", () => {
    render(
      <GoalManager
        goals={[
          {
            ...GOALS[0],
            id: "goal-achieved-no-score",
            title: "Finish the course",
            achievedAt: "2026-06-10T09:00:00.000Z",
            score: null,
            met: 0,
            total: 0,
            paceStatus: null,
          },
        ]}
        campaigns={CAMPAIGNS}
        todayKey={TODAY}
        mode={MODES.rpg}
      />,
    );

    const card = goalCard("Finish the course");
    expect(
      card.getByText("Goal achieved — no further periods required."),
    ).toBeInTheDocument();
    expect(card.queryByText(/No score yet/)).not.toBeInTheDocument();
  });

  test("lists campaigns with countdown and status; ended/archived are read-only", () => {
    renderManager();
    const active = campaignCard("Spring Push");
    expect(active.getByText(/15 days left/)).toBeInTheDocument();
    expect(active.getByText(/90-day/)).toBeInTheDocument();
    expect(
      active.getByRole("button", { name: /complete Spring Push early/i }),
    ).toBeInTheDocument();

    const ended = campaignCard("Winter Base");
    expect(ended.getByText(/Ended \d+ days? ago/)).toBeInTheDocument();
    expect(
      ended.queryByRole("button", { name: /complete/i }),
    ).not.toBeInTheDocument();
    expect(
      ended.queryByRole("button", { name: /archive/i }),
    ).not.toBeInTheDocument();
    expect(
      ended.getByRole("button", { name: /extend Winter Base/i }),
    ).toBeInTheDocument();

    const archived = campaignCard("Old Arc");
    expect(archived.getByText("Archived")).toBeInTheDocument();
    expect(
      archived.queryByRole("button", { name: /extend/i }),
    ).not.toBeInTheDocument();

    // Boundary: endAt === today is the first excluded day → ended.
    const finalDay = campaignCard("Final Day");
    expect(finalDay.getAllByText(/Ended/).length).toBeGreaterThan(0);
    expect(
      finalDay.queryByRole("button", { name: /complete/i }),
    ).not.toBeInTheDocument();
    expect(
      finalDay.getByRole("button", { name: /extend Final Day/i }),
    ).toBeInTheDocument();
  });
});

describe("GoalManager creation", () => {
  test("creates a goal with normalized tags, campaign, metric, and target date", async () => {
    const user = userEvent.setup();
    renderManager();

    const add = screen.getByRole("button", { name: "Add goal" });
    expect(add).toBeDisabled();
    await user.type(screen.getByLabelText("New goal title"), "Travel more");
    expect(add).toBeEnabled();
    await user.type(
      screen.getByLabelText("Tags for new goal"),
      "#Travel travel  #ADVENTURE",
    );
    await user.selectOptions(
      screen.getByLabelText("Campaign for new goal"),
      "camp-active",
    );
    await user.click(screen.getByLabelText("Add a metric"));
    await user.type(screen.getByLabelText("Metric target"), "5");
    await user.type(screen.getByLabelText("Metric current"), "1");
    await user.type(screen.getByLabelText("Metric unit"), "trips");
    await user.type(
      screen.getByLabelText("Target date for new goal"),
      "2026-09-01",
    );
    await user.click(add);

    expect(createGoal).toHaveBeenCalledWith({
      title: "Travel more",
      watchedTags: ["travel", "adventure"],
      metric: { target: 5, current: 1, unit: "trips" },
      targetDate: "2026-09-01",
      campaignId: "camp-active",
    });
  });

  test("creates a plain goal without optional fields", async () => {
    const user = userEvent.setup();
    renderManager();
    await user.type(screen.getByLabelText("New goal title"), "Sleep well");
    await user.click(screen.getByRole("button", { name: "Add goal" }));
    expect(createGoal).toHaveBeenCalledWith({
      title: "Sleep well",
      watchedTags: [],
    });
  });

  test("creates a campaign with chosen length", async () => {
    const user = userEvent.setup();
    renderManager();
    await user.type(screen.getByLabelText("Campaign title"), "Summer Arc");
    await user.selectOptions(screen.getByLabelText("Campaign length"), "60");
    await user.click(screen.getByRole("button", { name: "Create campaign" }));
    expect(createCampaign).toHaveBeenCalledWith({
      title: "Summer Arc",
      lengthDays: 60,
    });
  });
});

describe("GoalManager editing", () => {
  test("saves title/tags, clears metric/date/campaign with null contract", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = goalCard("Run a 10K");
    await user.click(card.getByRole("button", { name: /edit Run a 10K/i }));

    expect(card.getByLabelText("Goal title")).toHaveValue("Run a 10K");
    expect(card.getByLabelText("Watched tags")).toHaveValue("fitness");
    expect(card.getByLabelText("Target date")).toHaveValue("2026-12-31");
    expect(card.getByLabelText("Campaign")).toHaveValue("camp-active");
    expect(card.getByLabelText("Track a metric")).toBeChecked();

    await user.clear(card.getByLabelText("Goal title"));
    await user.type(card.getByLabelText("Goal title"), "Run a half marathon");
    await user.clear(card.getByLabelText("Watched tags"));
    await user.type(card.getByLabelText("Watched tags"), "#Running fitness");
    await user.click(card.getByLabelText("Track a metric"));
    await user.clear(card.getByLabelText("Target date"));
    await user.selectOptions(card.getByLabelText("Campaign"), "");
    await user.click(
      card.getByRole("button", { name: /save changes to Run a 10K/i }),
    );

    expect(updateGoal).toHaveBeenCalledWith({
      goalId: "goal-1",
      title: "Run a half marathon",
      watchedTags: ["running", "fitness"],
      metric: null,
      targetDate: null,
      campaignId: null,
    });
  });

  test("joins an active campaign and sets a metric with target date", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = goalCard("Meditate");
    await user.click(card.getByRole("button", { name: /edit Meditate/i }));
    await user.selectOptions(card.getByLabelText("Campaign"), "camp-active");
    await user.click(card.getByLabelText("Track a metric"));
    await user.type(card.getByLabelText("Metric target"), "10");
    await user.type(card.getByLabelText("Metric current"), "2");
    await user.type(card.getByLabelText("Metric unit"), "sessions");
    await user.type(card.getByLabelText("Target date"), "2026-08-01");
    await user.click(
      card.getByRole("button", { name: /save changes to Meditate/i }),
    );

    expect(updateGoal).toHaveBeenCalledWith({
      goalId: "goal-3",
      title: "Meditate",
      watchedTags: ["calm"],
      metric: { target: 10, current: 2, unit: "sessions" },
      targetDate: "2026-08-01",
      campaignId: "camp-active",
    });
  });

  test("rejects metric target 0 and empty title without calling updateGoal", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = goalCard("Run a 10K");
    await user.click(card.getByRole("button", { name: /edit Run a 10K/i }));
    await user.clear(card.getByLabelText("Metric target"));
    await user.type(card.getByLabelText("Metric target"), "0");
    await user.click(
      card.getByRole("button", { name: /save changes to Run a 10K/i }),
    );
    expect(await card.findByRole("alert")).toHaveTextContent(
      /metric target must be greater than 0/i,
    );
    expect(updateGoal).not.toHaveBeenCalled();

    await user.type(card.getByLabelText("Metric target"), "5");
    await user.clear(card.getByLabelText("Goal title"));
    await user.click(
      card.getByRole("button", { name: /save changes to Run a 10K/i }),
    );
    expect(await card.findByRole("alert")).toHaveTextContent(
      /goal title is required/i,
    );
    expect(updateGoal).not.toHaveBeenCalled();
  });

  test("ended-campaign goals stay editable; ended campaigns are not joinable", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = goalCard("Read more");
    await user.click(card.getByRole("button", { name: /edit Read more/i }));
    const select = card.getByLabelText("Campaign") as HTMLSelectElement;
    const values = [...select.options].map((o) => o.value);
    expect(values).toContain("camp-ended");
    expect(values).toContain("camp-active");
    expect(values).toContain("");
    expect(values).not.toContain("camp-archived");
    expect(values).not.toContain("camp-today");
  });

  test("clears an explicit target date when the goal has no campaign", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = goalCard("Stretch daily");
    await user.click(card.getByRole("button", { name: /edit Stretch daily/i }));
    expect(card.getByLabelText("Target date")).toHaveValue("2026-07-01");
    expect(card.getByLabelText("Campaign")).toHaveValue("");
    await user.clear(card.getByLabelText("Target date"));
    await user.click(
      card.getByRole("button", { name: /save changes to Stretch daily/i }),
    );
    expect(updateGoal).toHaveBeenCalledWith({
      goalId: "goal-4",
      title: "Stretch daily",
      watchedTags: ["mobility"],
      metric: null,
      targetDate: null,
      campaignId: null,
    });
  });

  test("shows server errors readably and keeps the form open", async () => {
    const user = userEvent.setup();
    vi.mocked(updateGoal).mockRejectedValueOnce(new Error("Goal not found"));
    renderManager();
    const card = goalCard("Run a 10K");
    await user.click(card.getByRole("button", { name: /edit Run a 10K/i }));
    await user.click(
      card.getByRole("button", { name: /save changes to Run a 10K/i }),
    );
    expect(await card.findByRole("alert")).toHaveTextContent("Goal not found");
    expect(card.getByLabelText("Goal title")).toBeInTheDocument();
  });
});

describe("GoalManager goal actions", () => {
  test("delete requires explicit confirmation; cancel dismisses", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = goalCard("Meditate");
    await user.click(card.getByRole("button", { name: /remove Meditate/i }));
    expect(deleteGoal).not.toHaveBeenCalled();
    expect(card.getByText(/Delete “Meditate”/)).toBeInTheDocument();
    // Focus lands on Cancel (the safe choice) when the prompt opens.
    expect(
      card.getByRole("button", { name: /cancel delete Meditate/i }),
    ).toHaveFocus();

    await user.click(
      card.getByRole("button", { name: /cancel delete Meditate/i }),
    );
    expect(deleteGoal).not.toHaveBeenCalled();
    // Cancelling returns focus to the Remove trigger.
    expect(
      card.getByRole("button", { name: /remove Meditate/i }),
    ).toHaveFocus();
    expect(card.queryByText(/Delete “Meditate”/)).not.toBeInTheDocument();

    await user.click(card.getByRole("button", { name: /remove Meditate/i }));
    await user.click(
      card.getByRole("button", { name: /confirm delete Meditate/i }),
    );
    expect(deleteGoal).toHaveBeenCalledWith({ goalId: "goal-3" });
  });

  test("mark achieved calls achieveGoal", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = goalCard("Run a 10K");
    await user.click(
      card.getByRole("button", { name: /mark Run a 10K achieved/i }),
    );
    expect(achieveGoal).toHaveBeenCalledWith({ goalId: "goal-1" });
  });
});

describe("GoalManager campaign actions", () => {
  test("extends a campaign with a future end date", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = campaignCard("Spring Push");
    await user.type(
      card.getByLabelText(/new end date for Spring Push/i),
      "2026-09-30",
    );
    await user.click(card.getByRole("button", { name: /extend Spring Push/i }));
    expect(extendCampaign).toHaveBeenCalledWith({
      campaignId: "camp-active",
      newEndAt: "2026-09-30",
    });
  });

  test("extend validation blocks past dates", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = campaignCard("Winter Base");
    await user.type(
      card.getByLabelText(/new end date for Winter Base/i),
      "2026-01-01",
    );
    await user.click(card.getByRole("button", { name: /extend Winter Base/i }));
    expect(await card.findByRole("alert")).toHaveTextContent(/after today/i);
    expect(extendCampaign).not.toHaveBeenCalled();
  });

  test("extend must move beyond the current end date, not just today", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = campaignCard("Spring Push");
    // 2026-06-20 is after today (2026-06-15) but before the current end
    // (2026-06-30) — extending backwards is not an extension.
    await user.type(
      card.getByLabelText(/new end date for Spring Push/i),
      "2026-06-20",
    );
    await user.click(card.getByRole("button", { name: /extend Spring Push/i }));
    expect(await card.findByRole("alert")).toHaveTextContent(
      /after today and after the current end date/i,
    );
    expect(extendCampaign).not.toHaveBeenCalled();
  });

  test("complete early requires confirmation", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = campaignCard("Spring Push");
    await user.click(
      card.getByRole("button", { name: /complete Spring Push early/i }),
    );
    expect(completeCampaign).not.toHaveBeenCalled();
    expect(
      card.getByRole("button", { name: /cancel complete Spring Push/i }),
    ).toHaveFocus();
    await user.click(
      card.getByRole("button", { name: /cancel complete Spring Push/i }),
    );
    expect(completeCampaign).not.toHaveBeenCalled();
    expect(
      card.getByRole("button", { name: /complete Spring Push early/i }),
    ).toHaveFocus();
    await user.click(
      card.getByRole("button", { name: /complete Spring Push early/i }),
    );
    await user.click(
      card.getByRole("button", {
        name: /confirm complete Spring Push early/i,
      }),
    );
    expect(completeCampaign).toHaveBeenCalledWith({
      campaignId: "camp-active",
    });
  });

  test("archive requires confirmation", async () => {
    const user = userEvent.setup();
    renderManager();
    const card = campaignCard("Spring Push");
    await user.click(
      card.getByRole("button", { name: /archive Spring Push/i }),
    );
    expect(archiveCampaign).not.toHaveBeenCalled();
    await user.click(
      card.getByRole("button", { name: /confirm archive Spring Push/i }),
    );
    expect(archiveCampaign).toHaveBeenCalledWith({
      campaignId: "camp-active",
    });
  });
});
