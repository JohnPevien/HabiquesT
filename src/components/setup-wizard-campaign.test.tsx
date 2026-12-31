import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { completeSetup, createCampaign, updateProfile } from "@/app/actions";
import { SetupWizard } from "@/components/setup-wizard";

vi.mock("@/app/actions", () => ({
  completeSetup: vi.fn(async () => ({
    goal: { id: "goal-1" },
    habit: { id: "habit-1" },
  })),
  createCampaign: vi.fn(async () => ({ id: "camp-42" })),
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

    await waitFor(() => expect(completeSetup).toHaveBeenCalledTimes(1));
    expect(completeSetup).toHaveBeenCalledWith({
      goalTitle: "Run a 10K",
      tags: ["fitness", "run"],
      campaignId: "camp-42",
      action: {
        kind: "habit",
        title: "Morning run",
        effort: "medium",
        schedule: { kind: "daily" },
      },
    });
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

    await waitFor(() => expect(completeSetup).toHaveBeenCalledTimes(1));
    expect(createCampaign).not.toHaveBeenCalled();
    const input = vi.mocked(completeSetup).mock.calls[0][0];
    expect(input).not.toHaveProperty("campaignId");
    expect(input).toEqual({
      goalTitle: "Read more",
      tags: ["reading"],
      action: {
        kind: "habit",
        title: "Read nightly",
        effort: "medium",
        schedule: { kind: "daily" },
      },
    });
  });

  test("task path passes kind 'task' and shares the same normalized tags", async () => {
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

    await waitFor(() => expect(completeSetup).toHaveBeenCalledTimes(1));
    expect(completeSetup).toHaveBeenCalledWith({
      goalTitle: "Ship MVP",
      tags: ["work"],
      action: {
        kind: "task",
        title: "Outline scope",
        effort: "small",
        dueDate: null,
      },
    });
  });

  test("mode/length choices are native radios with arrow-key navigation", async () => {
    const user = userEvent.setup();
    render(<SetupWizard />);
    const rpg = screen.getByRole("radio", {
      name: /ember campaign/i,
    }) as HTMLInputElement;
    expect(rpg.type).toBe("radio");
    expect(rpg).toBeChecked();
    rpg.focus();
    await user.keyboard("{ArrowRight}");
    const anime = screen.getByRole("radio", {
      name: /training arc/i,
    }) as HTMLInputElement;
    expect(anime).toBeChecked();
    expect(anime).toHaveFocus();
  });

  test("advancing moves focus to the next step's first control", async () => {
    const user = userEvent.setup();
    render(<SetupWizard />);
    await user.click(
      screen.getByRole("button", { name: "Enter Ember Campaign" }),
    );
    const length = (await screen.findByRole("radio", {
      name: "30 days",
    })) as HTMLInputElement;
    expect(length).toHaveFocus();
    await user.click(
      screen.getByRole("button", { name: "Skip campaign for now" }),
    );
    const goalInput = screen.getByLabelText(/what do you want to achieve/i);
    expect(goalInput).toHaveFocus();
    expect(goalInput).toHaveAttribute("maxlength", "200");
    await user.type(goalInput, "Run a 10K");
    await user.click(
      screen.getByRole("button", { name: "Continue to action step" }),
    );
    expect(
      screen.getByRole("radio", { name: "Recurring habit" }),
    ).toHaveFocus();
    expect(screen.getByLabelText(/daily habit title/i)).toHaveAttribute(
      "maxlength",
      "200",
    );
  });

  test("mode save failure shows a readable error and stays put", async () => {
    const user = userEvent.setup();
    vi.mocked(updateProfile).mockRejectedValueOnce(
      new Error("Could not save your mode"),
    );
    render(<SetupWizard />);
    await user.click(
      screen.getByRole("button", { name: "Enter Ember Campaign" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save your mode",
    );
    expect(
      screen.getByText("Step 1 of 4 — choose your world"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Enter Ember Campaign" }),
    );
    expect(
      await screen.findByText("Step 2 of 4 — pick a campaign"),
    ).toBeInTheDocument();
  });

  test("failure shows an alert, preserves entries, and retry calls completeSetup cleanly", async () => {
    const user = userEvent.setup();
    vi.mocked(completeSetup).mockRejectedValueOnce(
      new Error("Habit save failed"),
    );
    await goToGoalStep(user, { skipCampaign: true });
    await user.type(
      screen.getByLabelText(/what do you want to achieve/i),
      "Run a 10K",
    );
    await user.type(screen.getByLabelText(/tag to watch/i), "fitness");
    await user.click(
      screen.getByRole("button", { name: "Continue to action step" }),
    );
    await user.type(screen.getByLabelText(/daily habit title/i), "Morning run");
    await user.click(
      screen.getByRole("button", { name: /begin your campaign/i }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Habit save failed",
    );
    expect(screen.getByLabelText(/daily habit title/i)).toHaveValue(
      "Morning run",
    );
    expect(completeSetup).toHaveBeenCalledTimes(1);

    await user.click(
      screen.getByRole("button", { name: /begin your campaign/i }),
    );
    await waitFor(() => expect(completeSetup).toHaveBeenCalledTimes(2));
    const expectedInput = {
      goalTitle: "Run a 10K",
      tags: ["fitness"],
      action: {
        kind: "habit",
        title: "Morning run",
        effort: "medium",
        schedule: { kind: "daily" },
      },
    };
    expect(vi.mocked(completeSetup).mock.calls[0][0]).toEqual(expectedInput);
    expect(vi.mocked(completeSetup).mock.calls[1][0]).toEqual(expectedInput);
  });

  test("double submission is guarded while finishing", async () => {
    const user = userEvent.setup();
    let resolveSetup: ((value: unknown) => void) | undefined;
    vi.mocked(completeSetup).mockImplementationOnce(
      () =>
        new Promise<unknown>((resolve) => {
          resolveSetup = resolve;
        }) as never,
    );
    await goToGoalStep(user, { skipCampaign: true });
    await user.type(
      screen.getByLabelText(/what do you want to achieve/i),
      "Run a 10K",
    );
    await user.click(
      screen.getByRole("button", { name: "Continue to action step" }),
    );
    await user.type(screen.getByLabelText(/daily habit title/i), "Morning run");
    const finish = screen.getByRole("button", {
      name: /begin your campaign/i,
    });
    await user.click(finish);
    expect(finish).toBeDisabled();
    await user.click(finish);
    expect(completeSetup).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveSetup?.({ goal: { id: "goal-1" }, habit: { id: "habit-1" } });
    });
    expect(completeSetup).toHaveBeenCalledTimes(1);
  });

  test("campaign creation failure shows a readable error and stays on step 2", async () => {
    const user = userEvent.setup();
    vi.mocked(createCampaign).mockRejectedValueOnce(
      new Error("Could not start this campaign"),
    );
    render(<SetupWizard />);
    await user.click(
      screen.getByRole("button", { name: "Enter Ember Campaign" }),
    );
    await screen.findByText("Step 2 of 4 — pick a campaign");
    await user.click(
      screen.getByRole("button", { name: /start \d+-day campaign/i }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not start this campaign",
    );
    expect(
      screen.getByText("Step 2 of 4 — pick a campaign"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /start \d+-day campaign/i }),
    );
    expect(
      await screen.findByText("Step 3 of 4 — name one goal"),
    ).toBeInTheDocument();
    expect(createCampaign).toHaveBeenCalledTimes(2);
  });

  test("setup failure with a campaign shows an alert and retries the full payload", async () => {
    const user = userEvent.setup();
    vi.mocked(completeSetup).mockRejectedValueOnce(
      new Error("Goal save failed"),
    );
    await goToGoalStep(user);
    await user.type(
      screen.getByLabelText(/what do you want to achieve/i),
      "Run a 10K",
    );
    await user.type(screen.getByLabelText(/tag to watch/i), "fitness");
    await user.click(
      screen.getByRole("button", { name: "Continue to action step" }),
    );
    await user.type(screen.getByLabelText(/daily habit title/i), "Morning run");
    await user.click(
      screen.getByRole("button", { name: /begin your campaign/i }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Goal save failed",
    );
    expect(screen.getByLabelText(/daily habit title/i)).toHaveValue(
      "Morning run",
    );
    expect(completeSetup).toHaveBeenCalledTimes(1);
    await user.click(
      screen.getByRole("button", { name: /begin your campaign/i }),
    );
    await waitFor(() => expect(completeSetup).toHaveBeenCalledTimes(2));
    expect(completeSetup).toHaveBeenLastCalledWith({
      goalTitle: "Run a 10K",
      tags: ["fitness"],
      campaignId: "camp-42",
      action: {
        kind: "habit",
        title: "Morning run",
        effort: "medium",
        schedule: { kind: "daily" },
      },
    });
  });
});
