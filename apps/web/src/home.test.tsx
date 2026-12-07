import "./styles.css";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import {
  getListProjectsMockHandler,
  getReadEnvironmentHealthMockHandler,
} from "#src/api/generated/api.msw";
import type { Project } from "#src/api/generated/api.schemas";
import {
  getPreferences,
  PREFERENCES_KEY,
  resetPreferences,
  setPreferences,
} from "#src/lib/preferences";
import { healthFrom, PROJECT, project, up } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

// The cards of the home page and what finds a project among them (P2 C of the big test).

const DEV = "0198f0b2-0000-7000-8000-0000000000d1";

/** Boutique as its settings describe it, with a Dev the tool deploys after Local and Production. */
const boutique: Project = {
  ...project,
  description: "La boutique en ligne : commandes, paiements et livraisons de la marque.",
  tags: ["e-commerce", "client"],
  group: "Clients",
  environments: [
    ...project.environments,
    {
      ...project.environments[0]!,
      id: DEV,
      slug: "dev",
      name: "Dev",
      color: "teal",
      deployedByTool: true,
      deployments: [],
    },
  ],
};

/** A project of the group Interne, with no environment yet. */
const atelier: Project = {
  ...project,
  id: "0198f0b2-0000-7000-8000-0000000000a2",
  slug: "atelier",
  name: "Atelier",
  icon: "flask-conical",
  color: "teal",
  tags: ["Interne"],
  group: "Interne",
  environments: [],
};

/** A project in no group, whose name has an accent. */
const ecole: Project = {
  ...project,
  id: "0198f0b2-0000-7000-8000-0000000000a3",
  slug: "ecole",
  name: "École",
  description: "Les inscriptions des élèves.",
  tags: ["client", "interne"],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique, atelier, ecole] }),
  getReadEnvironmentHealthMockHandler(healthFrom(up)),
);

/** The names of the cards shown, in their order. */
const cards = () =>
  [...document.querySelectorAll("main li > div > :is(h2, h3)")].map(
    (heading) => heading.textContent,
  );

/** The card of a project, by its name, once it shows. */
const cardOf = (name: string) =>
  [...document.querySelectorAll("main li > div > :is(h2, h3)")]
    .find((heading) => heading.textContent === name)
    ?.closest("li");

describe("the card of a project", () => {
  it("shows its name, its tags, what it is for, a pill per environment and the ways to its pages", async () => {
    const screen = await renderApp("/");
    const name = screen.getByRole("heading", { name: "Boutique", exact: true });
    await expect.element(name).toBeVisible();
    // Under the heading of its group.
    expect(name.element().tagName).toBe("H3");
    const card = cardOf("Boutique")!;

    const tags = screen.getByRole("list", { name: "Tags de Boutique" });
    expect(
      tags
        .getByRole("listitem")
        .elements()
        .map((tag) => tag.textContent),
    ).toEqual(["e-commerce", "client"]);
    const description = screen.getByText(boutique.description);
    await expect.element(description).toBeVisible();
    await expect.element(description).toHaveAttribute("title", boutique.description);

    const environments = screen.getByRole("list", { name: "Environnements de Boutique" });
    const said = [
      "Local : 3 échoués en 24 h, 2 en cours, 1 en attente d'un événement",
      "Production : 3 échoués en 24 h, 2 en cours, 1 en attente d'un événement",
      "Dev : 3 échoués en 24 h, 2 en cours, 1 en attente d'un événement",
    ];
    // In their order, each named and titled with its whole state.
    await expect
      .poll(() =>
        environments
          .getByRole("link")
          .elements()
          .map((pill) => pill.getAttribute("title")),
      )
      .toEqual(said);
    for (const name of said) {
      await expect.element(environments.getByRole("link", { name, exact: true })).toBeVisible();
    }

    // Its editor, the runs of its Dev, its settings: an icon each, named with the project.
    const ways = [
      ["Éditeur de Boutique", "Éditeur", "/projects/boutique/editor"],
      ["Runs de Dev de Boutique", "Runs de Dev", "/projects/boutique/environments/dev/runs"],
      ["Réglages de Boutique", "Réglages", "/projects/boutique/settings"],
    ];
    for (const [label, title, href] of ways) {
      const link = screen.getByRole("link", { name: label, exact: true });
      await expect.element(link).toHaveAttribute("title", title);
      await expect.element(link).toHaveAttribute("href", href);
      expect(card.contains(link.element()), label).toBe(true);
    }
  });

  it("puts its mark over the edge of its banner", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Atelier" })).toBeVisible();
    const card = cardOf("Atelier")!;
    const banner = card.firstElementChild!.getBoundingClientRect();
    const mark = card
      .querySelector("[aria-hidden] > svg")!
      .closest("span")!
      .getBoundingClientRect();

    // 72 and 40 px at a text of 16 px: the console sizes in rem.
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    expect(banner.height).toBe(4.5 * rem);
    expect(mark.width).toBe(2.5 * rem);
    // Half over the banner, half under it.
    expect(mark.top).toBeLessThan(banner.bottom);
    expect(mark.bottom).toBeGreaterThan(banner.bottom);
  });

  it("says when an environment is missing, rather than an empty row", async () => {
    const screen = await renderApp("/");

    await expect
      .element(screen.getByText("Aucun environnement : ajoutez-en un sur la page du projet."))
      .toBeVisible();
    // No runs to go to: the editor and the settings only.
    expect(screen.getByRole("link", { name: /^Runs de .* de Atelier$/ }).elements()).toEqual([]);
    await expect
      .element(screen.getByRole("link", { name: "Réglages de Atelier", exact: true }))
      .toBeVisible();
  });

  it("says when the project was last opened in this browser", async () => {
    localStorage.removeItem(PREFERENCES_KEY);
    resetPreferences();
    setPreferences({
      opened: { [PROJECT]: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() },
    });
    const screen = await renderApp("/", { keepPreferences: true });

    await expect.element(screen.getByText("Ouvert il y a 2 heures")).toBeVisible();
    // The two others, never opened here.
    await expect.poll(() => screen.getByText("Pas encore ouvert ici").elements().length).toBe(2);
  });

  it("keeps when a project was opened, from any page of it", async () => {
    const screen = await renderApp("/projects/boutique/settings");
    await expect.element(screen.getByRole("heading", { level: 1 })).toBeVisible();

    await expect.poll(() => getPreferences().opened[PROJECT]).toBeDefined();
    const opened = Date.parse(getPreferences().opened[PROJECT]!);
    expect(Date.now() - opened).toBeLessThan(10_000);
    // Only this one.
    expect(Object.keys(getPreferences().opened)).toEqual([PROJECT]);

    await screen.router.navigate({ to: "/" });
    await expect.poll(() => cardOf("Boutique")?.textContent).toContain("Ouvert à l'instant");
  });
});

describe("the projects of the home page", () => {
  it("files them by group, those of none last, under a heading with their count", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Boutique" })).toBeVisible();

    const groups = screen.getByRole("region", { name: /^Groupe / });
    expect(groups.elements().map((group) => group.getAttribute("aria-label"))).toEqual([
      "Groupe Clients",
      "Groupe Interne",
      "Groupe sans groupe",
    ]);
    expect(groups.elements().map((group) => group.querySelector("h2")!.textContent)).toEqual([
      "Clients, 1 projet",
      "Interne, 1 projet",
      "Sans groupe, 1 projet",
    ]);
    expect(cards()).toEqual(["Boutique", "Atelier", "École"]);
  });

  it("draws no group heading when no project has a group", async () => {
    worker.use(getListProjectsMockHandler({ projects: [project] }));
    const screen = await renderApp("/");
    const name = screen.getByRole("heading", { name: "Boutique", exact: true });
    await expect.element(name).toBeVisible();

    expect(name.element().tagName).toBe("H2");
    expect(screen.getByRole("region", { name: /^Groupe / }).elements()).toEqual([]);
    // Nothing to choose a group from.
    expect(screen.getByRole("combobox", { name: "Groupe" }).elements()).toEqual([]);
    expect(screen.getByRole("group", { name: "Filtrer par tag" }).elements()).toEqual([]);
  });

  it("finds a project by its name, what it is for, a tag or its group, whatever the accents and the case", async () => {
    const screen = await renderApp("/");
    const search = screen.getByRole("searchbox", { name: "Chercher un projet" });
    await expect.element(search).toBeVisible();

    await userEvent.fill(search, "ecole");
    await expect.poll(cards).toEqual(["École"]);
    // In the address: a reload or a link keeps it.
    expect(screen.router.state.location.search).toEqual({ q: "ecole" });

    await userEvent.fill(search, "commandes");
    await expect.poll(cards).toEqual(["Boutique"]);
    await userEvent.fill(search, "INTERNE");
    await expect.poll(cards).toEqual(["Atelier", "École"]);
    // Each word, wherever it is.
    await userEvent.fill(search, "client élèves");
    await expect.poll(cards).toEqual(["École"]);

    await userEvent.fill(search, "");
    await expect.poll(cards).toEqual(["Boutique", "Atelier", "École"]);
    expect(screen.router.state.location.search).toEqual({});
  });

  it("narrows to the projects that have every tag chosen", async () => {
    const screen = await renderApp("/");
    const chips = screen.getByRole("group", { name: "Filtrer par tag" });
    await expect.element(chips).toBeVisible();
    // Each tag once, whatever its case.
    expect(
      chips
        .getByRole("button")
        .elements()
        .map((chip) => chip.textContent),
    ).toEqual(["client", "e-commerce", "Interne"]);

    const client = chips.getByRole("button", { name: "client" });
    await client.click();
    await expect.element(client).toHaveAttribute("aria-pressed", "true");
    await expect.poll(cards).toEqual(["Boutique", "École"]);

    await chips.getByRole("button", { name: "Interne" }).click();
    await expect.poll(cards).toEqual(["École"]);
    expect(screen.router.state.location.search).toEqual({ tags: ["client", "Interne"] });

    await client.click();
    await expect.poll(cards).toEqual(["Atelier", "École"]);
  });

  it("narrows to a group", async () => {
    const screen = await renderApp("/");
    const group = screen.getByRole("combobox", { name: "Groupe" });
    await expect.element(group).toBeVisible();

    await userEvent.selectOptions(group, "Interne");
    await expect.poll(cards).toEqual(["Atelier"]);
    expect(screen.getByRole("region", { name: /^Groupe / }).elements()).toHaveLength(1);

    await userEvent.selectOptions(group, "Tous");
    await expect.poll(cards).toEqual(["Boutique", "Atelier", "École"]);
  });

  it("opens with the filters of its address", async () => {
    const screen = await renderApp("/?q=bout&group=Clients");

    await expect.poll(cards).toEqual(["Boutique"]);
    await expect.element(screen.getByRole("searchbox")).toHaveValue("bout");
    await expect.element(screen.getByRole("combobox", { name: "Groupe" })).toHaveValue("Clients");
  });

  it("ignores a group of its address that no project has", async () => {
    const screen = await renderApp("/?group=Disparu");

    await expect.poll(cards).toEqual(["Boutique", "Atelier", "École"]);
    await expect.element(screen.getByRole("combobox", { name: "Groupe" })).toHaveValue("");
  });

  it("says when no project matches, and takes the filters back", async () => {
    const screen = await renderApp("/?tags=%5B%22client%22%5D");
    const search = screen.getByRole("searchbox", { name: "Chercher un projet" });
    await expect.poll(cards).toEqual(["Boutique", "École"]);

    await userEvent.fill(search, "rien de tel");
    await expect.element(screen.getByText(/^Aucun projet ne répond à ces filtres\./)).toBeVisible();
    expect(cards()).toEqual([]);

    await screen.getByRole("button", { name: "Retirer les filtres" }).click();
    await expect.poll(cards).toEqual(["Boutique", "Atelier", "École"]);
    await expect.element(search).toHaveValue("");
    await expect
      .element(screen.getByRole("button", { name: "client", exact: true }))
      .toHaveAttribute("aria-pressed", "false");
  });
});
