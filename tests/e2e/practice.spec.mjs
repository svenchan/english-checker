import { test, expect } from "@playwright/test";

// Synthetic learner text, never real student writing. The mock Groq server
// returns one grammar mistake for the bare "like", so the score is a stable
// 90 (100 - one 10-point grammar deduction).
const TEXT = "My sister like cats.";

test("practice check returns feedback and a score", async ({ page }) => {
  await page.goto("/");

  await page.locator("textarea").fill(TEXT);
  await page.getByRole("button", { name: "チェックする" }).click();

  await expect(page.getByText("90点")).toBeVisible();
  await expect(page.getByText("1個の改善点が見つかりました。")).toBeVisible();

  // The mistake card shows the correction the mock model produced.
  await expect(page.getByText("likes", { exact: true })).toBeVisible();
});
