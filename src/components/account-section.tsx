"use client";

// Account settings — profile settings (display name, timezone, week start,
// theme per ADR: times), export, permanent deletion (typed DELETE, ADR:
// deliberate not hidden), plus the disclaimer's permanent home.

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Download, Trash2 } from "lucide-react";

import { deleteAccount, exportPlayerData } from "@/app/account-actions";
import { updateProfile } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth/client";
import {
  applyThemeSetting,
  DEFAULT_PROFILE_SETTINGS,
  timezoneOptions,
  type ProfileSettings,
  type ThemeSetting,
} from "@/lib/profile-settings";

const INPUT_CLASS =
  "h-9 w-full rounded-lg border bg-input/30 px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

export function AccountSection({
  settings: settingsProp,
}: {
  /** Current profile settings from the page; defaults keep legacy renders. */
  settings?: ProfileSettings;
}) {
  const [, startTransition] = useTransition();
  const router = useRouter();
  const [token, setToken] = useState("");
  const [exported, setExported] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const initial = settingsProp ?? DEFAULT_PROFILE_SETTINGS;
  const [displayName, setDisplayName] = useState(initial.displayName);
  const [timezone, setTimezone] = useState(initial.timezone);
  const [weekStart, setWeekStart] = useState<0 | 1>(initial.weekStart);
  const [theme, setTheme] = useState<ThemeSetting>(initial.theme);
  const [settingsStatus, setSettingsStatus] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // The server re-renders with a fresh settings object after any unrelated
  // revalidation. Only sync a field when its prop value actually changed
  // since the last render — never erase unsaved edits on identity alone.
  const lastSettingsRef = useRef<ProfileSettings>(initial);
  useEffect(() => {
    if (!settingsProp) return;
    const prev = lastSettingsRef.current;
    if (prev.displayName !== settingsProp.displayName) {
      setDisplayName(settingsProp.displayName);
    }
    if (prev.timezone !== settingsProp.timezone) {
      setTimezone(settingsProp.timezone);
    }
    if (prev.weekStart !== settingsProp.weekStart) {
      setWeekStart(settingsProp.weekStart);
    }
    if (prev.theme !== settingsProp.theme) {
      setTheme(settingsProp.theme);
    }
    lastSettingsRef.current = settingsProp;
  }, [settingsProp]);

  // Theme: explicit Light/Dark beat the OS; System follows it live.
  useEffect(() => {
    applyThemeSetting(theme);
    if (theme !== "system") return;
    let media: MediaQueryList | undefined;
    try {
      media = window.matchMedia("(prefers-color-scheme: dark)");
    } catch {
      return;
    }
    if (!media || typeof media.addEventListener !== "function") return;
    const onChange = () => applyThemeSetting("system");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [theme]);

  function saveSettings(patch: {
    displayName?: string;
    timezone?: string;
    weekStart?: 0 | 1;
    theme?: ThemeSetting;
  }) {
    setSettingsError(null);
    setSettingsStatus(null);
    startTransition(async () => {
      try {
        await updateProfile(patch);
        setSettingsStatus("Settings saved.");
      } catch (e) {
        setSettingsError(
          e instanceof Error ? e.message : "Settings could not be saved.",
        );
      }
    });
  }

  function downloadExport() {
    startTransition(async () => {
      const data = await exportPlayerData();
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `habiquest-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setExported(
        `Exported ${data.goals.length} goals, ${data.habits.length} habits.`,
      );
    });
  }

  function destroy() {
    setError(null);
    startTransition(async () => {
      try {
        await deleteAccount({ confirmationToken: token });
        await authClient.signOut();
        router.push("/");
        router.refresh();
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Deletion failed. Try again.",
        );
      }
    });
  }

  return (
    <section aria-labelledby="account-h" className="space-y-4">
      <h2 id="account-h" className="text-lg font-semibold">
        Account
      </h2>

      <div className="space-y-4 rounded-xl border bg-card p-4">
        <h3 className="text-sm font-medium">Profile settings</h3>

        <form
          className="space-y-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = displayName.trim();
            if (!trimmed) {
              setSettingsError("Display name cannot be empty.");
              setSettingsStatus(null);
              return;
            }
            setDisplayName(trimmed);
            saveSettings({ displayName: trimmed });
          }}
        >
          <label
            htmlFor="settings-display-name"
            className="text-sm font-medium"
          >
            Display name
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="settings-display-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              autoComplete="name"
              className={INPUT_CLASS + " min-w-0 flex-1"}
            />
            <Button variant="outline" size="sm" type="submit">
              Save display name
            </Button>
          </div>
        </form>

        <div className="space-y-1.5">
          <label htmlFor="settings-timezone" className="text-sm font-medium">
            Timezone
          </label>
          <select
            id="settings-timezone"
            value={timezone}
            onChange={(e) => {
              setTimezone(e.target.value);
              saveSettings({ timezone: e.target.value });
            }}
            className={INPUT_CLASS}
          >
            {timezoneOptions(timezone).map((zone) => (
              <option key={zone} value={zone}>
                {zone.replace(/_/g, " ")}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">
            Your day starts and ends in this timezone, wherever you travel.
          </p>
        </div>

        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">Week start</legend>
          <div className="flex gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="account-week-start"
                value="0"
                checked={weekStart === 0}
                onChange={() => {
                  setWeekStart(0);
                  saveSettings({ weekStart: 0 });
                }}
                className="size-4 accent-primary"
              />
              Sunday
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="account-week-start"
                value="1"
                checked={weekStart === 1}
                onChange={() => {
                  setWeekStart(1);
                  saveSettings({ weekStart: 1 });
                }}
                className="size-4 accent-primary"
              />
              Monday
            </label>
          </div>
          <p className="text-xs text-muted-foreground">
            Weekly goals close at the end of the week that starts on this day.
          </p>
        </fieldset>

        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">Theme</legend>
          <div className="flex flex-wrap gap-4">
            {(["system", "light", "dark"] as const).map((value) => (
              <label
                key={value}
                className="flex items-center gap-2 text-sm capitalize"
              >
                <input
                  type="radio"
                  name="account-theme"
                  value={value}
                  checked={theme === value}
                  onChange={() => {
                    setTheme(value);
                    saveSettings({ theme: value });
                  }}
                  className="size-4 accent-primary"
                />
                {value}
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            System follows your device. Light and Dark always win.
          </p>
        </fieldset>

        {settingsStatus ? (
          <p role="status" className="text-xs text-primary">
            {settingsStatus}
          </p>
        ) : null}
        {settingsError ? (
          <p role="alert" className="text-xs text-destructive">
            {settingsError}
          </p>
        ) : null}
      </div>

      <div className="rounded-xl border bg-card p-4">
        <p className="text-sm font-medium">Export your data</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Everything you own, as JSON — goals, habits, history, tasks.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onPress={downloadExport}
        >
          <Download aria-hidden className="size-3.5" /> Download export
        </Button>
        {exported ? (
          <p className="mt-2 text-xs text-primary">{exported}</p>
        ) : null}
      </div>

      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
        <p className="text-sm font-medium text-destructive">Delete account</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Permanently removes your account, goals, habits, and full history.
          This cannot be undone. Type{" "}
          <span className="font-mono font-semibold">DELETE</span> to confirm.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <label htmlFor="delete-token" className="sr-only">
            Type DELETE to confirm permanent deletion
          </label>
          <input
            id="delete-token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="DELETE"
            autoComplete="off"
            className="h-8 w-32 rounded-lg border bg-input/30 px-2.5 font-mono text-sm uppercase outline-none focus-visible:border-destructive focus-visible:ring-3 focus-visible:ring-destructive/20"
          />
          <Button
            variant="destructive"
            size="sm"
            isDisabled={token !== "DELETE"}
            onPress={destroy}
          >
            <Trash2 aria-hidden className="size-3.5" /> Delete permanently
          </Button>
        </div>
        {error ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        HabiquesT — all worlds, names, and characters are original and not
        affiliated with any game, anime, or franchise. This is a personal
        productivity tool, not medical or mental-health treatment. Your data is
        visible only to you.
      </p>
    </section>
  );
}
