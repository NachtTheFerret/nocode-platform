import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
// feature:email
import { linkOf, waitForEmail } from "@repo/email/testing";
// end feature:email

test("signs up, then signs in again to reach a private page", async ({ page }) => {
  const email = `${randomUUID()}@example.com`;
  const password = "correct horse battery staple";
  await page.goto("/sign-up");
  await page.getByLabel("Name", { exact: true }).fill("Ada");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign up" }).click();
  // feature:email
  // The link of the email confirms the address, and leads to the sign-in page: it signs no one in.
  await expect(page.getByRole("status")).toContainText(email);
  await page.goto(linkOf(await waitForEmail(email)).href);
  await expect(page.getByRole("status")).toContainText("Your address is confirmed");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // end feature:email
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();

  await page.goto("/account");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
});
