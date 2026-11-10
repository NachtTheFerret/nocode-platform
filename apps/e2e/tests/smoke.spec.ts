import { expect, test } from "@playwright/test";

test("the home page loads the projects from the API", async ({ page }) => {
  const projects = page.waitForResponse((response) => response.url().endsWith("/api/projects"));
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Projets" })).toBeVisible();
  expect((await projects).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Nouveau projet" })).toBeVisible();
});
