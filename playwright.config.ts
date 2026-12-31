import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright config for HabiquesT.
 * @see https://playwright.dev/docs/test-configuration
 *
 * One port everywhere: `E2E_PORT` (default 3100) drives `baseURL`, the
 * webServer `url`, and the `next dev` / `next start` port, so local and
 * CI runs cannot drift apart. (Previously `baseURL` defaulted to 3000
 * while the webServer listened on 3100.) `E2E_BASE_URL` overrides the
 * origin — the server port is then taken from it when it has one.
 *
 * Builds: with `E2E_PREBUILT=1` (set by the CI workflow and
 * `pnpm check:full` after their own `pnpm build`) the webServer only
 * starts the already-built production app with `next start` — locally
 * too — and never reuses a server already listening on the port, so a
 * stale dev server can't pass for the production build. Without it,
 * CI builds then starts, and local runs use the fast dev server.
 * Either way there is exactly one production build per run.
 */

// The port is interpolated into the webServer shell command below,
// so it must be a plain number — reject anything else at load time.
function assertValidPort(port: string): string {
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error(
      `E2E_PORT must be a number between 1 and 65535, got "${port}".`,
    );
  }
  return port;
}

const defaultPort = assertValidPort(process.env.E2E_PORT ?? "3100");

function portForBaseURL(baseURL: string, fallback: string): string {
  try {
    return new URL(baseURL).port || fallback;
  } catch {
    return fallback;
  }
}

const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${defaultPort}`;
const port = assertValidPort(portForBaseURL(baseURL, defaultPort));
const prebuilt = process.env.E2E_PREBUILT === "1";

const serverCommand = prebuilt
  ? `pnpm start --port ${port}`
  : process.env.CI
    ? `pnpm build && pnpm start --port ${port}`
    : `pnpm dev --port ${port}`;

export default defineConfig({
  testDir: "./e2e",

  // Playwright specs only; unit tests (*.test.ts) run under Vitest.
  testMatch: "**/*.spec.ts",

  fullyParallel: true,

  forbidOnly: !!process.env.CI,

  retries: process.env.CI ? 2 : 0,

  workers: process.env.CI ? 1 : undefined,

  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "html",

  timeout: 30 * 1000,

  expect: {
    timeout: 5 * 1000,
  },

  use: {
    baseURL,
    trace: "on-first-retry",
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
    },
  ],

  webServer: {
    // CI tests the production build (closer to what users receive);
    // local dev uses the fast dev server. Port 3000 collides with a
    // sibling project on this machine — override with E2E_PORT.
    command: serverCommand,
    url: baseURL,
    reuseExistingServer: !process.env.CI && !prebuilt,
    timeout: 120 * 1000,
  },
});
