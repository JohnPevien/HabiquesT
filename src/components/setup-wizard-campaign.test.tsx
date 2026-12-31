import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  createCampaign,
  createGoal,
  createHabit,
  createTask,
} from "@/app/actions";
import { SetupWizard } from "@/components/setup-wizard";

vi.mock("@/app/actions", () => ({
  createCampaign: vi.fn(async () => ({ id: "camp-42" })),
  createGoal: vi.fn(async () => ({ id: "goal-1" })),
  createHabit: vi.fn(async () => ({ id: "habit-1" })),
  createTask: vi.fn(async () => ({ id: "task-1" })),
  updateProfile: vi.fn(async () => undefined),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createCampaign).mockResolvedValue({ id: "camp-42" } as never);
});

async function goToGoalStep(
  user: ReturnType<typeof userEvent.setup>,
  options: { skipCampaign?: boolean; length?: string } = {},
) {
  render(<SetupWizard />);
  await user.click(
    screen.getByRole("button", { name: "Enter Ember Campaign" }),
  );
  await screen.findByText("Step 2 of 4 — pick a campaign");
  if (options.skipCampaign) {
    await user.click(
      screen.getByRole("button", { name: "Skip campaign for now" }),
    );
  } else {
    if (options.length) {
      await user.click(
        screen.getByRole("radio", { name: `${options.length} days` }),
      );
    }
    await user.click(
      screen.getByRole("button", { name: /start \d+-day campaign/i }),
    );
  }
  await screen.findByText("Step 3 of 4 — name one goal");
}

describe("SetupWizard campaign association", () => {
  test("links the chosen campaign and normalized tags to habit and goal", async () => {
    const user = userEvent.setup();
    await goToGoalStep(user, { length: "60" });
    expect(createCampaign).toHaveBeenCalledWith({
      title: "Ember Campaign — 60 days",
      lengthDays: 60,
    });

    await user.type(
      screen.getByLabelText(/what do you want to achieve/i),
      "Run a 10K",
    );
    await user.type(
      screen.getByLabelText(/tag to watch/i),
      "#Fitness fitness #RUN",
    );
    await user.click(
      screen.getByRole("button", { name: "Continue to action step" }),
    );
    await screen.findByText("Step 4 of 4 — add one action");
    await user.type(screen.getByLabelText(/daily habit title/i), "Morning run");
    await user.click(
      screen.getByRole("button", { name: /begin your campaign/i }),
    );

    expect(createGoal).toHaveBeenCalledWith({
      title: "Run a 10K",
      watchedTags: ["fitness", "run"],
      campaignId: "camp-42",
    });
    expect(createHabit).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Morning run",
        tags: ["fitness", "run"],
      }),
    );
  });

  test("skipped campaign leaves the goal without a campaign", async () => {
    const user = userEvent.setup();
    await goToGoalStep(user, { skipCampaign: true });

    await user.type(
      screen.getByLabelText(/what do you want to achieve/i),
      "Read more",
    );
    await user.type(screen.getByLabelText(/tag to watch/i), "Reading");
    await user.click(
      screen.getByRole("button", { name: "Continue to action step" }),
    );
    await user.type(
      screen.getByLabelText(/daily habit title/i),
      "Read nightly",
    );
    await user.click(
      screen.getByRole("button", { name: /begin your campaign/i }),
    );

    expect(createCampaign).not.toHaveBeenCalled();
    expect(createGoal).toHaveBeenCalledTimes(1);
    const goalArg = vi.mocked(createGoal).mock.calls[0][0] as {
      campaignId?: string;
      watchedTags: string[];
    };
    expect(goalArg.campaignId).toBeUndefined();
    expect(goalArg.watchedTags).toEqual(["reading"]);
    expect(createHabit).toHaveBeenCalledWith(
      expect.objectContaining({ tags: ["reading"] }),
    );
  });

  test("task path shares the same normalized tags", async () => {
    const user = userEvent.setup();
    await goToGoalStep(user, { skipCampaign: true });

    await user.type(
      screen.getByLabelText(/what do you want to achieve/i),
      "Ship MVP",
    );
    await user.type(screen.getByLabelText(/tag to watch/i), "  Work  #WORK ");
    await user.click(
      screen.getByRole("button", { name: "Continue to action step" }),
    );
    await user.click(screen.getByRole("radio", { name: "One-off task" }));
    await user.type(screen.getByLabelText(/task title/i), "Outline scope");
    await user.click(
      screen.getByRole("button", { name: /begin your campaign/i }),
    );

    expect(createGoal).toHaveBeenCalledWith(
      expect.objectContaining({ watchedTags: ["work"] }),
    );
    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Outline scope", tags: ["work"] }),
    );
  });
});
