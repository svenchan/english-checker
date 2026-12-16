import { test, expect } from "@playwright/test";

// Synthetic learner text, never real student writing. 15 effective words so a
// test answer is scored rather than left unscored. The mock Groq server flags
// the bare "like", so the score is a stable 90.
const TEXT =
  "My younger sister really like cats very much and she has three cats at home.";

test("time attack starts a timed session and submits", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: "タイムアタック、新機能" }).click();

  await page.getByRole("button", { name: "開始" }).click();
  await expect(page.locator("textarea")).toBeVisible();

  await page.locator("textarea").fill(TEXT);
  await page.getByRole("button", { name: "提出する" }).click();

  // The test answer is scored and the submit is recorded.
  await expect(page.getByText("90点")).toBeVisible();
  await expect(page.getByRole("button", { name: "新しく書く" })).toBeVisible();
});
