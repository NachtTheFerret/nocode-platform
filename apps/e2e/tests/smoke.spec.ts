import { expect, test } from "@playwright/test";

import { SHOP } from "#fixtures/environments";
import { PREFERENCES_KEY } from "#tests/fixtures";

test("the home page loads the projects from the API", async ({ page }) => {
  const projects = page.waitForResponse((response) => response.url().endsWith("/api/projects"));
  await page.goto("/");

  // Exactly: the heading of a group says its count of projects.
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect((await projects).status()).toBe(200);
  // The project the global setup created, in the list: not an empty one.
  await expect(
    page.getByRole("main").getByRole("link", { name: SHOP.name, exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "New project" })).toBeVisible();
});

test("the proxy of the console keeps its connections open, to the API and to the browser", async ({
  request,
}) => {
  // Closed after each read, each request to /api cost the proxy a connection to the API and the
  // browser one to the console: a run of the e2e left more sockets waiting (TIME_WAIT) than
  // Windows has ports, and the next run could no longer connect.
  const response = await request.get("/api/projects");
  expect(response.status()).toBe(200);
  expect(response.headers().connection).toBe("keep-alive");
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
  await expect(html).toHaveAttribute("lang", "en");
  await expect(html).toHaveAttribute("data-density", "compact");
  await expect(html).toHaveAttribute("data-text-size", "medium");
  expect(await fontSize()).toBe("15px");

  await page.evaluate(
    (key) =>
      localStorage.setItem(
        key,
        '{"language":"fr","theme":"light","density":"comfort","textSize":"small"}',
      ),
    PREFERENCES_KEY,
  );
  await page.reload();
  await expect(html).not.toHaveClass(/dark/);
  await expect(html).toHaveAttribute("lang", "fr");
  await expect(html).toHaveAttribute("style", /color-scheme: light/);
  await expect(html).toHaveAttribute("data-density", "comfort");
  await expect(html).toHaveAttribute("data-text-size", "small");
  expect(await fontSize()).toBe("14px");
});
