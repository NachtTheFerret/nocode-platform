import "./styles.css";
import { describe, expect, it } from "vitest";

import {
  getListProjectsMockHandler,
  getRenameProjectMockHandler,
  getSaveEnvironmentMockHandler,
  getTestConnectionMockHandler,
} from "#src/api/generated/api.msw";
import type { Project } from "#src/api/generated/api.schemas";
import { project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

/** Boutique: a store, teal; Local a laptop, sky; Production with no colour of its own. */
const boutique: Project = {
  ...project,
  icon: "store",
  color: "teal",
  environments: project.environments.map((environment) =>
    environment.slug === "local" ? { ...environment, icon: "laptop", color: "sky" } : environment,
  ),
};

const worker = mockApi(getListProjectsMockHandler({ projects: [boutique] }));

/** The header of the page, in its main landmark. */
const headerOf = () => document.querySelector("main header")!;

describe("the icon and the colour of a project and of an environment", () => {
  it("draws the accent of the environment at the top of the header, and on the switch", async () => {
    const screen = await renderApp("/projects/boutique/environments/local");
    await expect
      .element(screen.getByRole("heading", { name: "Tableau de bord", level: 1 }))
      .toBeVisible();

    expect(headerOf().className).toContain("shadow-[inset_0_3px_0_var(--color-sky-500)]");
    const current = screen
      .getByRole("list", { name: "Environnement" })
      .getByRole("link", { name: /^Local/ })
      .element();
    expect(current.className).toContain("bg-sky-500/15");
  });

  it("keeps the magenta of a production without a colour of its own", async () => {
    const screen = await renderApp("/projects/boutique/environments/production");
    await expect
      .element(screen.getByRole("heading", { name: "Tableau de bord", level: 1 }))
      .toBeVisible();

    expect(headerOf().className).toContain("shadow-[inset_0_3px_0_var(--color-production)]");
  });

  it("draws no accent for an environment without a colour, not named like a production", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            environments: boutique.environments.map((environment) => ({
              ...environment,
              color: null,
            })),
          },
        ],
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/local");
    await expect
      .element(screen.getByRole("heading", { name: "Tableau de bord", level: 1 }))
      .toBeVisible();

    expect(headerOf().className).not.toContain("inset_0_3px");
  });

  it("chooses them in the settings of an environment, and sends them, none taken away", async () => {
    const sent: unknown[] = [];
    worker.use(
      getTestConnectionMockHandler({ state: "up", self: "api", revision: 2, ms: 1 }),
      getSaveEnvironmentMockHandler(async ({ request }) => {
        const body = (await request.json()) as object;
        sent.push(body);
        return { ...boutique.environments[0]!, ...body };
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/local/settings");
    const colours = screen.getByRole("group", { name: "Couleur de l'environnement" });
    const icons = screen.getByRole("group", { name: "Icône de l'environnement" });
    await expect.element(colours.getByRole("radio", { name: "Ciel" })).toBeChecked();
    await expect.element(icons.getByRole("radio", { name: "Ordinateur" })).toBeChecked();

    await colours.getByTitle("Vert").click();
    await icons.getByTitle("Aucune").click();
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ icon: null, color: "green" });
  });

  it("marks a project with no icon by the first character of its name, a whole emoji", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          { ...project, name: "🚀 Fusée" },
          { ...project, id: "00000000-0000-4000-8000-0000000000e1", slug: "ete", name: "été" },
          {
            ...project,
            id: "00000000-0000-4000-8000-0000000000e2",
            slug: "equipe",
            name: "👩‍💻 Équipe",
          },
        ],
      }),
    );
    const screen = await renderApp("/");
    /** The mark over the name of a project, on its card: hidden from a screen reader. */
    const markOf = async (name: string) => {
      const heading = screen.getByRole("heading", { name, level: 2 });
      await expect.element(heading).toBeVisible();
      return heading.element().closest("li")?.querySelector("span[aria-hidden]")?.textContent;
    };

    expect(await markOf("🚀 Fusée")).toBe("🚀");
    expect(await markOf("été")).toBe("é");
    expect(await markOf("👩‍💻 Équipe")).toBe("👩‍💻");
  });

  it("chooses them in the settings of a project, and sends them with its name", async () => {
    const sent: unknown[] = [];
    worker.use(
      getRenameProjectMockHandler(async ({ request }) => {
        const body = (await request.json()) as object;
        sent.push(body);
        return { ...boutique, ...body };
      }),
    );
    const screen = await renderApp("/projects/boutique/settings");
    const colours = screen.getByRole("group", { name: "Couleur du projet" });
    await expect.element(colours.getByRole("radio", { name: "Sarcelle" })).toBeChecked();
    await expect.element(screen.getByRole("button", { name: "Enregistrer" })).toBeDisabled();

    await colours.getByTitle("Rose").click();
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.poll(() => sent.length).toBe(1);
    // With the rest of « Général », as it was.
    expect(sent[0]).toEqual({
      name: "Boutique",
      icon: "store",
      color: "pink",
      description: "",
      tags: [],
      group: null,
    });
  });
});
