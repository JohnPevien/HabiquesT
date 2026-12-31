// Profile settings shared by the page (server) and the account section
// (client): display name, IANA timezone, week start, and theme override.
// Theme resolution lives here so the "system beats nothing, explicit beats
// the OS" rule (ADR: times) is pure and testable.

export type ThemeSetting = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export interface ProfileSettings {
  displayName: string;
  timezone: string;
  /** 0 = Sunday, 1 = Monday — weekly quotas close on this boundary. */
  weekStart: 0 | 1;
  theme: ThemeSetting;
}

export const DEFAULT_PROFILE_SETTINGS: ProfileSettings = {
  displayName: "Player",
  timezone: "UTC",
  weekStart: 1,
  theme: "system",
};

/** Curated IANA zones offered in the settings selector (backlog #3). */
export const PROFILE_TIMEZONES: readonly string[] = [
  "UTC",
  "Atlantic/Reykjavik",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Africa/Cairo",
  "Africa/Johannesburg",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Kolkata",
  "Asia/Dhaka",
  "Asia/Manila",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Shanghai",
  "Asia/Taipei",
  "Asia/Seoul",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Pacific/Auckland",
  "America/Santiago",
  "America/Sao_Paulo",
  "America/New_York",
  "America/Toronto",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Pacific/Honolulu",
];

/**
 * Selector options: the curated list plus the player's current zone when it
 * is not curated, so a stored zone is never silently dropped.
 */
export function timezoneOptions(current: string): string[] {
  const options = [...PROFILE_TIMEZONES];
  if (current && !options.includes(current)) {
    options.push(current);
  }
  return options;
}

/** Explicit light/dark always beat the OS; system follows the OS. */
export function resolveTheme(
  setting: ThemeSetting,
  prefersDark: boolean,
): ResolvedTheme {
  if (setting === "light" || setting === "dark") return setting;
  return prefersDark ? "dark" : "light";
}

/** True when the OS/browser prefers dark. Defaults to light when unknown. */
export function systemPrefersDark(): boolean {
  try {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return false;
    }
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/**
 * Apply a resolved theme to the document root: the `dark` class drives the
 * shadcn `.dark` tokens and Tailwind's `dark:` variant in globals.css, and
 * `color-scheme` keeps native controls/scrollbars matched.
 */
export function applyResolvedTheme(
  resolved: ResolvedTheme,
  root: HTMLElement | null | undefined = typeof document !== "undefined"
    ? document.documentElement
    : null,
): void {
  if (!root) return;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
  root.dataset.theme = resolved;
}

/** Resolve a setting against the OS preference and apply it in one step. */
export function applyThemeSetting(
  setting: ThemeSetting,
  root?: HTMLElement | null,
): ResolvedTheme {
  const resolved = resolveTheme(setting, systemPrefersDark());
  applyResolvedTheme(resolved, root);
  return resolved;
}
