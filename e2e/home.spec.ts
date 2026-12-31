import { expect, test } from "@playwright/test";

test.describe("signed-out landing", () => {
  test("shows the HabiquesT pitch, title, and a sign-in link", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(page).toHaveTitle(/HabiquesT/);
    await expect(page.getByRole("main")).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: "Habits with Momentum." }),
    ).toBeVisible();
    await expect(page.getByText(/rolling 7-day Momentum/i)).toBeVisible();
    await expect(
      page.getByRole("link", { name: /sign in to begin/i }),
    ).toBeVisible();
  });

  test("sign-in link leads to the sign-in page", async ({ page }) => {
    await page.goto("/");

    await page.getByRole("link", { name: /sign in to begin/i }).click();

    await expect(page).toHaveURL(/\/auth\/sign-in$/);
    await expect(
      page.getByRole("heading", { name: "Enter the game" }),
    ).toBeVisible();
  });
});

test.describe("signed-out sign-in page", () => {
  test("offers Google and email magic link, without submitting", async ({
    page,
  }) => {
    await page.goto("/auth/sign-in");

    await expect(page.getByRole("main")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /continue with google/i }),
    ).toBeVisible();

    const email = page.getByLabel("Email");
    await expect(email).toBeVisible();

    const send = page.getByRole("button", { name: /send magic link/i });
    await expect(send).toBeDisabled();

    // Typing an address enables the submit button; nothing is sent
    // (no real sign-in in e2e — see signed-in.spec.ts for the opt-in path).
    await email.fill("player@example.com");
    await expect(send).toBeEnabled();
  });
});
