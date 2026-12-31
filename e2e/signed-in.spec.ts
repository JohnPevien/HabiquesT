import { existsSync } from "node:fs";

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

/**
 * Opt-in signed-in checks — backlog #2 (signed-in pass) and #3 (profile
 * settings). Deterministic and read-only: these tests never sign in,
 * never submit a form, and never mutate the test account. They only
 * view the dashboard/settings and run axe.
 *
 * Enable by creating a Playwright storage state for a dedicated,
 * disposable test account once (sign in manually in a headed browser,
 * save the authenticated state outside the repo), then point
 * E2E_AUTH_STORAGE_STATE at it:
 *
 *   E2E_AUTH_STORAGE_STATE=/path/outside/repo/auth.json \
 *     pnpm exec playwright test e2e/signed-in.spec.ts
 *
 * Without that env var (e.g. CI, which has no production credentials
 * and no test account) every test below skips. If the variable points
 * at a missing file, this spec fails fast instead of skipping. Never
 * commit a storage state file: it is a live session credential.
 */

const storageState = process.env.E2E_AUTH_STORAGE_STATE;
if (storageState && !existsSync(storageState)) {
  throw new Error(
    `E2E_AUTH_STORAGE_STATE is set ("${storageState}") but no file exists there. ` +
      "Create a storage state for a disposable test account, or unset the variable to skip the signed-in specs.",
  );
}
const hasStorageState = !!storageState;

test.describe("@signed-in dashboard and profile settings", () => {
  test.beforeEach(() => {
    test.skip(
      !hasStorageState,
      "requires E2E_AUTH_STORAGE_STATE pointing at a test-account storage state",
    );
  });

  if (hasStorageState) {
    test.use({ storageState });
  }

  test("dashboard renders signed-in, without the sign-in pitch", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(page.getByRole("main")).toBeVisible();
    await expect(
      page.getByRole("link", { name: /sign in to begin/i }),
    ).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("profile settings controls are present and labelled", async ({
    page,
  }) => {
    await page.goto("/");

    const displayName = page.getByLabel(/display name/i);
    await expect(displayName).toBeVisible();
    await expect(displayName).toBeEnabled();

    await expect(page.getByLabel(/time\s?zone/i)).toBeVisible();
    await expect(
      page.getByRole("group", { name: /week start/i }),
    ).toBeVisible();
    await expect(page.getByRole("group", { name: /theme/i })).toBeVisible();
  });

  test("@a11y signed-in dashboard and settings have no violations", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Account" })).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
});
