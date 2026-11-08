import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { getCheckHealthMockHandler } from "#src/api/generated/api.msw";
import { mockApi, renderApp } from "#src/testing";

// The whole SPA, routes included, against MSW.

const worker = mockApi(
  getCheckHealthMockHandler({
    status: "ok",
    info: { postgres: { status: "up" } },
    error: {},
    details: { postgres: { status: "up" } },
  }),
);

describe("an address that names no page", () => {
  it("says so, with the way home", async () => {
    const screen = await renderApp("/an/old/link");
    await expect.element(screen.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Back to the home page" })).toBeVisible();
  });
});

describe("home page", () => {
  it("says the API is up, with what it checked", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByText("The API is up: postgres.")).toBeVisible();
  });

  it("reports the API down, then recovers", async () => {
    worker.use(http.get("*/health", () => new HttpResponse(null, { status: 503 })));
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("alert")).toMatchTextContent(/down/);

    worker.resetHandlers();
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.element(screen.getByText("The API is up: postgres.")).toBeVisible();
  });

  it("reports the API down when a later check fails", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByText("The API is up: postgres.")).toBeVisible();
    worker.use(http.get("*/health", () => new HttpResponse(null, { status: 503 })));
    // Back on the tab, TanStack Query checks again.
    window.dispatchEvent(new Event("visibilitychange"));
    await expect.element(screen.getByRole("alert")).toMatchTextContent(/down/);
  });
});
