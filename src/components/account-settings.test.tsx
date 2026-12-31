import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { updateProfile } from "@/app/actions";
import { AccountSection } from "@/components/account-section";
import type { ProfileSettings } from "@/lib/profile-settings";

vi.mock("@/app/actions", () => ({
  updateProfile: vi.fn(async () => undefined),
  updateHabit: vi.fn(async () => undefined),
  archiveHabit: vi.fn(async () => undefined),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/account-actions", () => ({
  deleteAccount: vi.fn(async () => ({ deleted: true })),
  exportPlayerData: vi.fn(async () => ({ goals: [], habits: [] })),
}));
vi.mock("@/lib/auth/client", () => ({
  authClient: { signOut: vi.fn(async () => undefined) },
}));

const SETTINGS: ProfileSettings = {
  displayName: "Ada",
  timezone: "Asia/Singapore",
  weekStart: 1,
  theme: "system",
};

function installMatchMedia(prefersDark: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const query = {
    matches: prefersDark,
    media: "(prefers-color-scheme: dark)",
    addEventListener: vi.fn(
      (_type: string, cb: (e: { matches: boolean }) => void) => {
        listeners.add(cb);
      },
    ),
    removeEventListener: vi.fn(
      (_type: string, cb: (e: { matches: boolean }) => void) => {
        listeners.delete(cb);
      },
    ),
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => query),
  );
  return query;
}

beforeEach(() => {
  vi.mocked(updateProfile).mockClear();
  installMatchMedia(false);
});

afterEach(() => {
  document.documentElement.classList.remove("dark");
  document.documentElement.style.colorScheme = "";
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
});

describe("AccountSection profile settings", () => {
  test("shows the current display name, timezone, week start, and theme", () => {
    render(<AccountSection settings={SETTINGS} />);

    expect(screen.getByLabelText(/display name/i)).toHaveValue("Ada");
    expect(screen.getByLabelText(/timezone/i)).toHaveValue("Asia/Singapore");
    expect(screen.getByRole("radio", { name: /monday/i })).toBeChecked();
    expect(screen.getByRole("radio", { name: /system/i })).toBeChecked();
  });

  test("saving a new display name calls updateProfile with the trimmed name", async () => {
    const user = userEvent.setup();
    render(<AccountSection settings={SETTINGS} />);

    const input = screen.getByLabelText(/display name/i);
    await user.clear(input);
    await user.type(input, "  Grace  ");
    await user.click(
      screen.getByRole("button", { name: /save display name/i }),
    );

    await waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith({ displayName: "Grace" }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(/saved/i);
  });

  test("changing the timezone persists it", async () => {
    const user = userEvent.setup();
    render(<AccountSection settings={SETTINGS} />);

    await user.selectOptions(
      screen.getByLabelText(/timezone/i),
      "Europe/London",
    );

    await waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith({
        timezone: "Europe/London",
      }),
    );
  });

  test("choosing Sunday as week start persists weekStart 0", async () => {
    const user = userEvent.setup();
    render(<AccountSection settings={SETTINGS} />);

    await user.click(screen.getByRole("radio", { name: /sunday/i }));

    await waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith({ weekStart: 0 }),
    );
  });

  test("choosing Dark persists theme dark and applies the dark class", async () => {
    const user = userEvent.setup();
    render(<AccountSection settings={SETTINGS} />);

    await user.click(screen.getByRole("radio", { name: /^dark$/i }));

    await waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith({ theme: "dark" }),
    );
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );
  });

  test("explicit Light beats a dark OS preference", async () => {
    installMatchMedia(true);
    const user = userEvent.setup();
    render(<AccountSection settings={SETTINGS} />);

    // System + dark OS resolves to dark on mount.
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );

    await user.click(screen.getByRole("radio", { name: /^light$/i }));

    await waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith({ theme: "light" }),
    );
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(false),
    );
  });

  test("an unrelated revalidation (new settings object, same values) keeps unsaved edits", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<AccountSection settings={SETTINGS} />);

    const input = screen.getByLabelText(/display name/i);
    await user.clear(input);
    await user.type(input, "Unsaved name");

    // Page re-renders with a fresh object identity but identical values.
    rerender(<AccountSection settings={{ ...SETTINGS }} />);

    expect(input).toHaveValue("Unsaved name");
    expect(screen.getByLabelText(/timezone/i)).toHaveValue("Asia/Singapore");
    expect(updateProfile).not.toHaveBeenCalled();
  });

  test("genuinely changed prop values sync into the controls", () => {
    const { rerender } = render(<AccountSection settings={SETTINGS} />);

    rerender(
      <AccountSection
        settings={{
          ...SETTINGS,
          displayName: "Grace",
          timezone: "Europe/London",
          weekStart: 0,
        }}
      />,
    );

    expect(screen.getByLabelText(/display name/i)).toHaveValue("Grace");
    expect(screen.getByLabelText(/timezone/i)).toHaveValue("Europe/London");
    expect(screen.getByRole("radio", { name: /sunday/i })).toBeChecked();
  });

  test("System follows the OS preference on mount", async () => {
    installMatchMedia(true);
    render(<AccountSection settings={SETTINGS} />);

    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );
  });
});

describe("AccountSection without settings (legacy renders)", () => {
  test("still renders the deletion gate with defaults", async () => {
    const user = userEvent.setup();
    render(<AccountSection />);

    expect(screen.getByLabelText(/display name/i)).toHaveValue("Player");
    expect(
      screen.getByRole("button", { name: /delete permanently/i }),
    ).toBeDisabled();
    await user.type(screen.getByLabelText(/type delete to confirm/i), "DELETE");
    expect(
      screen.getByRole("button", { name: /delete permanently/i }),
    ).toBeEnabled();
  });
});
