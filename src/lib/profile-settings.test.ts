import { afterEach, describe, expect, test, vi } from "vitest";

import {
  applyResolvedTheme,
  PROFILE_TIMEZONES,
  resolveTheme,
  systemPrefersDark,
  timezoneOptions,
} from "@/lib/profile-settings";

describe("resolveTheme", () => {
  test("explicit light/dark beat the OS preference", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("dark", true)).toBe("dark");
  });

  test("system follows the OS preference", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
});

describe("systemPrefersDark", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("reads prefers-color-scheme from matchMedia", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );
    expect(systemPrefersDark()).toBe(true);
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false })),
    );
    expect(systemPrefersDark()).toBe(false);
  });

  test("defaults to light when matchMedia is unavailable", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(systemPrefersDark()).toBe(false);
  });
});

describe("applyResolvedTheme", () => {
  afterEach(() => {
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "";
    delete document.documentElement.dataset.theme;
  });

  test("dark adds the dark class and dark color-scheme", () => {
    applyResolvedTheme("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  test("light removes the dark class and sets light color-scheme", () => {
    document.documentElement.classList.add("dark");
    applyResolvedTheme("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});

describe("timezoneOptions", () => {
  test("includes UTC and curated zones", () => {
    const options = timezoneOptions("UTC");
    expect(options).toContain("UTC");
    expect(options).toContain("Asia/Singapore");
    expect(options).toContain("Asia/Manila");
    expect(PROFILE_TIMEZONES).toContain("America/New_York");
  });

  test("always includes the current zone, even when not curated", () => {
    expect(timezoneOptions("Pacific/Kiritimati")).toContain(
      "Pacific/Kiritimati",
    );
  });

  test("has no duplicates", () => {
    const options = timezoneOptions("Asia/Singapore");
    expect(new Set(options).size).toBe(options.length);
  });
});
