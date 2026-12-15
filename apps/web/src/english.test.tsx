import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import {
  getListProjectsMockHandler,
  getReadEnvironmentHealthMockHandler,
} from "#src/api/generated/api.msw";
import type { Environment } from "#src/api/generated/api.schemas";
import { showLanguage } from "#src/i18n/i18n";
import { DEFAULT_LANGUAGE } from "#src/i18n/languages";
import { setPreferences } from "#src/lib/preferences";
import { healthFrom, linkedRepository, project, up } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

// Each page moved to the files of texts, opened in English: nothing of it is left in French, its
// tooltips and the names a screen reader says included. A page joins the list once it is moved.

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentHealthMockHandler(healthFrom(up)),
);

/** What the project of the tests says itself, in the language of its author. */
const DATA = [
  project.name,
  ...project.environments.map((environment) => environment.name),
  ...project.applications.map((application) => application.name),
];

const FRENCH =
  /[àâçèéêëîïôùûœ]|\s[:;?!](?:\s|$)|\b(?:aucune?|ce|cette|dans|de|des|du|et|la|le|les|leurs?|nouveau|nouvelle|ou|par|pas|pour|projets?|ses|son|sur|un|une|vers|vos|vous)\b/i;

/** Every text of the page and of the names, tooltips and hints of its elements, in French. */
function frenchOnPage() {
  const texts: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    if (parent && !parent.closest("script, style, code, pre")) {
      texts.push(walker.currentNode.textContent ?? "");
    }
  }
  for (const element of document.body.querySelectorAll("*")) {
    for (const name of ["aria-label", "title", "placeholder", "alt", "aria-description"]) {
      texts.push(element.getAttribute(name) ?? "");
    }
  }
  return texts.filter((text) =>
    FRENCH.test(DATA.reduce((left, data) => left.replaceAll(data, "X"), text)),
  );
}

const [local, production] = project.environments as [Environment, Environment];

const PAGES = [
  { path: "/", heading: "Projects" },
  { path: "/projects/new", heading: "New project" },
  { path: `/projects/${project.slug}`, heading: project.name },
  { path: `/projects/${project.slug}/settings`, heading: "Project settings" },
  {
    path: `/projects/${project.slug}/settings?tab=repository`,
    heading: "Project settings",
  },
  // Local, read by the browser, and one deployed by hand: their forms differ.
  {
    path: `/projects/${project.slug}/environments/${local.slug}/settings`,
    heading: `Edit environment ${local.name}`,
  },
  {
    path: `/projects/${project.slug}/environments/${production.slug}/settings`,
    heading: `Edit environment ${production.name}`,
  },
  { path: "/settings", heading: "Settings" },
];

describe("in English", () => {
  for (const { path, heading } of PAGES) {
    it(`${path} says nothing in French`, async () => {
      worker.use(
        http.get("*/projects/:projectId/repository", () => HttpResponse.json(linkedRepository)),
      );
      const { getByRole, queryClient } = await renderApp(path);
      await expect.element(getByRole("heading", { level: 1 })).toBeVisible();
      // All it reads is there: what comes late has its texts too.
      await expect.poll(() => queryClient.isFetching()).toBe(0);
      // The same page in French is seen as such: the check would otherwise prove nothing.
      if (DEFAULT_LANGUAGE !== "en") {
        expect(frenchOnPage()).not.toEqual([]);
      }

      setPreferences({ language: "en" });
      await showLanguage("en");
      await expect.element(getByRole("heading", { level: 1, name: heading })).toBeVisible();

      await expect.poll(() => frenchOnPage().filter((text) => text !== "Français")).toEqual([]);
    });
  }
});
