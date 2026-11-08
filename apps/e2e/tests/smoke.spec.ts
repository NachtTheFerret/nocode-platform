import { expect, test } from "@playwright/test";

test("the page loads and shows that the API is up", async ({ page }) => {
  const health = page.waitForResponse((response) => response.url().endsWith("/api/health"));
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  expect((await health).status()).toBe(200);
  await expect(page.getByText(/^The API is up/)).toBeVisible();
});
