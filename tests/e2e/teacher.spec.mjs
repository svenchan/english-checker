import { test, expect } from "@playwright/test";

// Matches the defaults in scripts/seed-e2e-db.mjs.
const USERNAME = "teacher";
const PASSWORD = "e2e-password";

// Synthetic learner text, never real student writing.
const TEXT = "My sister like cats.";

test("teacher signs in and replays a saved check", async ({ page }) => {
  // Submit one practice check so there is a row to replay.
  await page.goto("/");
  await page.locator("textarea").fill(TEXT);
  await page.getByRole("button", { name: "チェックする" }).click();
  await expect(page.getByText("90点")).toBeVisible();

  // Visiting /teacher without a session redirects to the sign-in page.
  await page.goto("/teacher");
  await expect(page).toHaveURL(/\/login/);

  await page.getByLabel("ユーザー名").fill(USERNAME);
  await page.getByLabel("パスワード").fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン" }).click();

  await expect(page).toHaveURL(/\/teacher/);
  await expect(page.getByRole("heading", { name: "提出履歴" })).toBeVisible();
  await expect(page.getByText(TEXT, { exact: true }).first()).toBeVisible();
});
