import { expect, test } from "@playwright/test";

test("the home page loads the projects from the API", async ({ page }) => {
  const projects = page.waitForResponse((response) => response.url().endsWith("/api/projects"));
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Projets" })).toBeVisible();
  expect((await projects).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Nouveau projet" })).toBeVisible();
});

test("the page takes its theme, density and text size before the app draws it: the defaults, or what the viewer chose", async ({
  page,
}) => {
  // Without its scripts, the page is what index.html and its first script make of it.
  await page.route("**/assets/*.js", (route) => route.abort());
  await page.goto("/");
  const html = page.locator("html");
  // The size is the stylesheet's, by the attribute: a coarse pointer takes it a step up.
  const fontSize = () => html.evaluate((element) => getComputedStyle(element).fontSize);
  await expect(html).toHaveClass(/dark/);
  await expect(html).toHaveAttribute("data-density", "compact");
  await expect(html).toHaveAttribute("data-text-size", "medium");
  expect(await fontSize()).toBe("15px");

  await page.evaluate(() =>
    localStorage.setItem(
      "nocode.preferences",
      '{"theme":"light","density":"comfort","textSize":"small"}',
    ),
  );
  await page.reload();
  await expect(html).not.toHaveClass(/dark/);
  await expect(html).toHaveAttribute("style", /color-scheme: light/);
  await expect(html).toHaveAttribute("data-density", "comfort");
  await expect(html).toHaveAttribute("data-text-size", "small");
  expect(await fontSize()).toBe("14px");
});
