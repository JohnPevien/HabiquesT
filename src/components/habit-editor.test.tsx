import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { archiveHabit, updateHabit } from "@/app/actions";
import { HabitEditor } from "@/components/habit-editor";
import type { Habit } from "@/lib/engine";

vi.mock("@/app/actions", () => ({
  updateHabit: vi.fn(async () => undefined),
  archiveHabit: vi.fn(async () => undefined),
}));

const HABIT: Habit = {
  id: "h1",
  title: "Morning run",
  tags: ["fitness"],
  effort: "medium",
  schedule: { kind: "daily" },
  createdAt: "2026-09-01",
};

beforeEach(() => {
  vi.mocked(updateHabit).mockClear();
  vi.mocked(archiveHabit).mockClear();
});

describe("HabitEditor", () => {
  test("shows the habit and an edit affordance when collapsed", () => {
    render(<HabitEditor habit={HABIT} />);

    expect(screen.getByText("Morning run")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /edit morning run/i }),
    ).toBeInTheDocument();
  });

  test("saving title, tags, effort, and a weekdays schedule calls updateHabit", async () => {
    const user = userEvent.setup();
    render(<HabitEditor habit={HABIT} />);

    await user.click(screen.getByRole("button", { name: /edit morning run/i }));

    const title = screen.getByLabelText(/title/i);
    await user.clear(title);
    await user.type(title, "Evening run");

    const tags = screen.getByLabelText(/tags/i);
    await user.clear(tags);
    await user.type(tags, "Fitness,  HEALTH");

    await user.selectOptions(screen.getByLabelText(/effort/i), "major");
    await user.selectOptions(screen.getByLabelText(/schedule/i), "weekdays");

    // Switching to weekdays defaults to Mon–Fri; narrow to Tue/Thu.
    await user.click(screen.getByRole("checkbox", { name: /monday/i }));
    await user.click(screen.getByRole("checkbox", { name: /wednesday/i }));
    await user.click(screen.getByRole("checkbox", { name: /friday/i }));

    await user.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() =>
      expect(updateHabit).toHaveBeenCalledWith({
        habitId: "h1",
        title: "Evening run",
        tags: ["fitness", "health"],
        effort: "major",
        schedule: { kind: "weekdays", days: [2, 4] },
      }),
    );
  });

  test("editing a times-per-week habit saves its count", async () => {
    const user = userEvent.setup();
    const habit: Habit = {
      ...HABIT,
      schedule: { kind: "times-per-week", count: 3 },
    };
    render(<HabitEditor habit={habit} />);

    await user.click(screen.getByRole("button", { name: /edit morning run/i }));
    const count = screen.getByLabelText(/times per week/i);
    await user.clear(count);
    await user.type(count, "4");
    await user.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() =>
      expect(updateHabit).toHaveBeenCalledWith(
        expect.objectContaining({
          habitId: "h1",
          schedule: { kind: "times-per-week", count: 4 },
        }),
      ),
    );
  });

  test("editing a times-per-day habit saves its count", async () => {
    const user = userEvent.setup();
    const habit: Habit = {
      ...HABIT,
      schedule: { kind: "times-per-day", count: 2 },
    };
    render(<HabitEditor habit={habit} />);

    await user.click(screen.getByRole("button", { name: /edit morning run/i }));
    const count = screen.getByLabelText(/times per day/i);
    await user.clear(count);
    await user.type(count, "3");
    await user.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() =>
      expect(updateHabit).toHaveBeenCalledWith(
        expect.objectContaining({
          habitId: "h1",
          schedule: { kind: "times-per-day", count: 3 },
        }),
      ),
    );
  });

  test("archive requires confirmation; confirming calls archiveHabit", async () => {
    const user = userEvent.setup();
    render(<HabitEditor habit={HABIT} />);

    await user.click(
      screen.getByRole("button", { name: /archive morning run/i }),
    );

    // First click only opens the confirmation — nothing is archived yet.
    expect(archiveHabit).not.toHaveBeenCalled();
    expect(screen.getByText(/archive morning run\?/i)).toBeInTheDocument();
    expect(
      screen.getByText(/can’t be undone|can't be undone/i),
    ).toBeInTheDocument();
    // The collapsed helper and the confirmation both state this.
    expect(screen.getAllByText(/history stays/i).length).toBeGreaterThan(0);

    await user.click(
      screen.getByRole("button", { name: /confirm archive morning run/i }),
    );

    await waitFor(() =>
      expect(archiveHabit).toHaveBeenCalledWith({ habitId: "h1" }),
    );
  });

  test("cancelling archive focuses Cancel, then restores focus to Archive", async () => {
    const user = userEvent.setup();
    render(<HabitEditor habit={HABIT} />);

    const archiveButton = screen.getByRole("button", {
      name: /archive morning run/i,
    });
    await user.click(archiveButton);

    const cancelButton = screen.getByRole("button", { name: /cancel/i });
    expect(cancelButton).toHaveFocus();

    await user.click(cancelButton);

    expect(archiveHabit).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: /confirm archive morning run/i }),
    ).not.toBeInTheDocument();
    expect(archiveButton).toHaveFocus();
    expect(screen.getByText("Morning run")).toBeInTheDocument();
  });

  test("clicking Edit after Archive and then Cancel does not reopen archive confirmation", async () => {
    const user = userEvent.setup();
    render(<HabitEditor habit={HABIT} />);

    await user.click(
      screen.getByRole("button", { name: "Archive Morning run" }),
    );
    expect(
      screen.getByRole("group", { name: "Confirm archiving Morning run" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Edit Morning run" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(
      screen.queryByRole("group", { name: "Confirm archiving Morning run" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Confirm archive Morning run" }),
    ).not.toBeInTheDocument();
  });

  test("schedule hint says changes apply tomorrow when today is already recorded", async () => {
    const user = userEvent.setup();
    render(<HabitEditor habit={HABIT} />);

    await user.click(screen.getByRole("button", { name: /edit morning run/i }));

    expect(
      screen.getByText(/tomorrow if today is already recorded/i),
    ).toBeInTheDocument();
  });

  test("cancel discards edits without calling updateHabit", async () => {
    const user = userEvent.setup();
    render(<HabitEditor habit={HABIT} />);

    await user.click(screen.getByRole("button", { name: /edit morning run/i }));
    const title = screen.getByLabelText(/title/i);
    await user.clear(title);
    await user.type(title, "Changed");
    await user.click(screen.getByRole("button", { name: /cancel/i }));

    expect(updateHabit).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/title/i)).not.toBeInTheDocument();
    expect(screen.getByText("Morning run")).toBeInTheDocument();
  });

  test("a weekdays schedule with no days chosen cannot be saved", async () => {
    const user = userEvent.setup();
    const habit: Habit = {
      ...HABIT,
      schedule: { kind: "weekdays", days: [1] },
    };
    render(<HabitEditor habit={habit} />);

    await user.click(screen.getByRole("button", { name: /edit morning run/i }));
    await user.click(screen.getByRole("checkbox", { name: /monday/i }));

    expect(screen.getByRole("button", { name: /save/i })).toBeDisabled();
    expect(updateHabit).not.toHaveBeenCalled();
  });

  test("an archived habit renders no editor", () => {
    render(<HabitEditor habit={{ ...HABIT, archivedAt: "2026-09-24" }} />);

    expect(
      screen.queryByRole("button", { name: /edit morning run/i }),
    ).not.toBeInTheDocument();
  });
});
