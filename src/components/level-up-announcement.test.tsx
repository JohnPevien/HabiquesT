import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";

import { LevelUpAnnouncement } from "@/components/level-up-announcement";
import { MODES } from "@/lib/modes";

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
  // jsdom here exposes no localStorage; install an in-memory Storage.
  Object.defineProperty(window, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
  });
});

describe("LevelUpAnnouncement (#6)", () => {
  test("first observation at a level initializes without celebrating", () => {
    render(<LevelUpAnnouncement playerId="p1" level={3} mode={MODES.rpg} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(localStorage.getItem("habiquest-announced-level:p1")).toBe("3");
  });

  test("an actual level increase announces once with the mode template", async () => {
    const user = userEvent.setup();
    const view = render(
      <LevelUpAnnouncement playerId="p1" level={1} mode={MODES.anime} />,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    view.rerender(
      <LevelUpAnnouncement playerId="p1" level={2} mode={MODES.anime} />,
    );
    expect(
      screen.getByText("Rank 2 reached — your aura sharpens."),
    ).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: "Dismiss level announcement" }),
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("no repeat on remount at the same level", () => {
    const view = render(
      <LevelUpAnnouncement playerId="p1" level={1} mode={MODES.rpg} />,
    );
    view.rerender(
      <LevelUpAnnouncement playerId="p1" level={2} mode={MODES.rpg} />,
    );
    expect(screen.getByRole("status")).toBeVisible();
    view.unmount();

    render(<LevelUpAnnouncement playerId="p1" level={2} mode={MODES.rpg} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("switching modes does not retrigger and updates pending copy", () => {
    const view = render(
      <LevelUpAnnouncement playerId="p1" level={1} mode={MODES.rpg} />,
    );
    // Mode switch alone: no announcement.
    view.rerender(
      <LevelUpAnnouncement playerId="p1" level={1} mode={MODES.arcade} />,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    // Level gain, then mode switch: announcement survives with new-mode copy.
    view.rerender(
      <LevelUpAnnouncement playerId="p1" level={2} mode={MODES.arcade} />,
    );
    expect(screen.getByText("Stage 2 unlocked — insert coin.")).toBeVisible();
    view.rerender(
      <LevelUpAnnouncement playerId="p1" level={2} mode={MODES.anime} />,
    );
    expect(
      screen.getByText("Rank 2 reached — your aura sharpens."),
    ).toBeVisible();
  });

  test("announced levels are per player", () => {
    const view = render(
      <LevelUpAnnouncement playerId="p1" level={1} mode={MODES.rpg} />,
    );
    view.rerender(
      <LevelUpAnnouncement playerId="p1" level={2} mode={MODES.rpg} />,
    );
    expect(screen.getByRole("status")).toBeVisible();
    view.unmount();

    // A different player at level 2 is a first observation, not a replay.
    render(<LevelUpAnnouncement playerId="p2" level={2} mode={MODES.rpg} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("animation, when present, is motion-safe only (reduced motion keeps copy)", () => {
    const view = render(
      <LevelUpAnnouncement playerId="p1" level={1} mode={MODES.rpg} />,
    );
    view.rerender(
      <LevelUpAnnouncement playerId="p1" level={2} mode={MODES.rpg} />,
    );
    const status = screen.getByRole("status");
    const icon = status.querySelector("svg");
    expect(icon?.getAttribute("class") ?? "").toContain("motion-safe:");
    expect(status.className).not.toMatch(/(^|\s)animate-/);
    expect(
      screen.getByText("Renown 2 — the guild marks your name."),
    ).toBeVisible();
  });

  test("a multi-level jump announces the reached level once", () => {
    const view = render(
      <LevelUpAnnouncement playerId="p1" level={1} mode={MODES.rpg} />,
    );
    view.rerender(
      <LevelUpAnnouncement playerId="p1" level={4} mode={MODES.rpg} />,
    );
    expect(
      screen.getByText("Renown 4 — the guild marks your name."),
    ).toBeVisible();
    expect(localStorage.getItem("habiquest-announced-level:p1")).toBe("4");
  });
});
