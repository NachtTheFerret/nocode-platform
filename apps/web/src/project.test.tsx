// The styles of the app: the motion of a removal that asks first.
import "./styles.css";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { page as browser, cdp, userEvent } from "vitest/browser";

import { getListProjectsQueryKey } from "#src/api/generated/api";
import {
  getAddEnvironmentMockHandler,
  getCheckEnvironmentMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
} from "#src/api/generated/api.msw";
import { setPreferences } from "#src/lib/preferences";
import {
  engine,
  LOCAL,
  PRODUCTION,
  project,
  PROJECT,
  runs,
  up,
  workflows,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(({ params }) =>
    params.environmentId === LOCAL
      ? up
      : { state: "refused", message: "The admin API refuses this key" },
  ),
  // The overview of an environment just added, which the page opens.
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
);

const page = `/projects/${PROJECT}`;

/** The entrances by `settle` running on the page. */
const settling = () =>
  document
    .getAnimations()
    .filter(
      (animation): animation is CSSAnimation =>
        animation instanceof CSSAnimation && animation.animationName === "settle",
    );

describe("the page of a project", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it("shows each environment, its address, its state and the revision it serves", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await expect.element(main.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await expect.element(main.getByRole("heading", { name: "Local", level: 2 })).toBeVisible();
    await expect.element(main.getByText("http://localhost:3000")).toBeVisible();
    await expect.element(main.getByText("révision 1")).toBeVisible();
    await expect
      .element(main.getByText("Clé refusée : vérifiez la clé ADMIN_API_KEY"))
      .toBeVisible();
  });

  it("names the environment each action of a card acts on", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await expect.element(main.getByRole("heading", { name: "Production", level: 2 })).toBeVisible();

    await expect
      .element(main.getByRole("button", { name: "Vue d'ensemble de Production" }))
      .toBeVisible();
    await expect
      .element(main.getByRole("button", { name: "Les runs de Production" }))
      .toBeVisible();
    await main.getByRole("button", { name: "Retirer l'environnement Local…" }).click();
    await expect
      .element(main.getByRole("button", { name: "Garder l'environnement Local" }))
      .toBeVisible();
  });

  it("says when an environment can no longer be checked, without what it served before, its card as tall", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/state", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(up),
      ),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await expect.element(main.getByText("révision 1").first()).toBeVisible();

    down = true;
    // Back to the tab: each environment is checked again.
    focusManager.setFocused(true);

    await expect
      .poll(() => main.getByText("L'outil n'a pas pu vérifier cet environnement").elements().length)
      .toBe(2);
    expect(main.getByText("révision 1").elements()).toEqual([]);
    // Its rows stay, with « — »: the card keeps its height.
    for (const label of ["Workflows", "API d'administration"]) {
      const values = main
        .getByText(label, { exact: true })
        .elements()
        .map((term) => term.nextElementSibling?.textContent);
      expect(values, label).toEqual(["—", "—"]);
    }
  });

  for (const dates of ["relative", "absolute"] as const) {
    it(`keeps a long date inside its card on the smallest phone, read ${dates}`, async () => {
      await browser.viewport(320, 640);
      onTestFinished(() => browser.viewport(1280, 800));
      // Added 20 hours ago: « il y a 20 heures », as wide as a relative date gets.
      const createdAt = new Date(Date.now() - 20 * 3_600_000).toISOString();
      worker.use(
        getListProjectsMockHandler({
          projects: [
            {
              ...project,
              environments: project.environments.map((environment) => ({
                ...environment,
                createdAt,
              })),
            },
          ],
        }),
      );
      const screen = await renderApp(page);
      setPreferences({ dates });
      const main = screen.getByRole("main");
      await expect.element(main.getByRole("heading", { name: "Local", level: 2 })).toBeVisible();
      await expect
        .poll(() => main.element().querySelector("li time")?.textContent)
        .toMatch(dates === "relative" ? /^il y a 20 heures$/ : /2026|\d{2}:\d{2}/);

      const lines = (element: Element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      };
      for (const time of main.element().querySelectorAll("li time")) {
        const card = time.closest("li")!;
        // A relative date still on one line; the labels too.
        if (dates === "relative") {
          expect(lines(time), time.textContent ?? "").toBe(1);
        }
        for (const label of card.querySelectorAll("dt")) {
          expect(lines(label), label.textContent ?? "").toBe(1);
        }
        const inner =
          card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight);
        expect(time.getBoundingClientRect().right, time.textContent ?? "").toBeLessThanOrEqual(
          inner + 0.5,
        );
      }
    });
  }

  it("adds an environment, and opens it", async () => {
    let projects = [{ ...project, environments: [] as typeof project.environments }];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getAddEnvironmentMockHandler(async ({ request }) => {
        expect(await request.json()).toEqual({
          name: "Local",
          url: "http://localhost:3000",
          key: "a-key-of-the-admin-api-for-the-tests-only",
        });
        projects = [project];
        return project.environments[0]!;
      }),
    );
    const screen = await renderApp(page);

    await screen.getByRole("textbox", { name: "Nom" }).fill("Local");
    await screen.getByRole("textbox", { name: "Adresse de l'API" }).fill("http://localhost:3000/");
    await screen
      .getByLabelText("Clé d'administration")
      .fill("a-key-of-the-admin-api-for-the-tests-only");
    await screen.getByRole("button", { name: "Ajouter" }).click();

    await expect.element(screen.getByRole("heading", { name: "Local", level: 1 })).toBeVisible();
  });

  it("opens an environment just added though the projects cannot be read again", async () => {
    let reads = 0;
    worker.use(
      http.get("*/projects", () => {
        reads += 1;
        return reads === 1
          ? HttpResponse.json({ projects: [{ ...project, environments: [] }] })
          : new HttpResponse(null, { status: 503 });
      }),
      getAddEnvironmentMockHandler(project.environments[0]!),
    );
    const screen = await renderApp(page);

    await screen.getByRole("textbox", { name: "Nom" }).fill("Local");
    await screen.getByRole("textbox", { name: "Adresse de l'API" }).fill("http://localhost:3000/");
    await screen
      .getByLabelText("Clé d'administration")
      .fill("a-key-of-the-admin-api-for-the-tests-only");
    await screen.getByRole("button", { name: "Ajouter" }).click();

    await expect.element(screen.getByRole("heading", { name: "Local", level: 1 })).toBeVisible();
    expect(screen.getByText(/introuvable/).query()).toBeNull();
  });

  it("says a name already taken, and a key too short before asking", async () => {
    worker.use(
      http.post("*/projects/:projectId/environments", () =>
        HttpResponse.json({ statusCode: 409, message: "taken" }, { status: 409 }),
      ),
    );
    const screen = await renderApp(page);
    await screen.getByRole("textbox", { name: "Nom" }).fill("Local");
    await screen.getByRole("textbox", { name: "Adresse de l'API" }).fill("http://localhost:3000");
    await screen.getByLabelText("Clé d'administration").fill("short");
    await screen.getByRole("button", { name: "Ajouter" }).click();

    await expect.element(screen.getByText(/32 caractères au moins/)).toBeVisible();

    await screen
      .getByLabelText("Clé d'administration")
      .fill("a-key-of-the-admin-api-for-the-tests-only");
    await screen.getByRole("button", { name: "Ajouter" }).click();
    await expect
      .element(screen.getByRole("main").getByRole("alert"))
      .toHaveTextContent("Ce projet a déjà un environnement de ce nom.");
  });

  it("says an address that is none under its field, and leaves « Ajouter » to send again", async () => {
    let sent = false;
    worker.use(
      http.post("*/projects/:projectId/environments", () => {
        sent = true;
        return HttpResponse.json({ statusCode: 500, message: "not expected" }, { status: 500 });
      }),
    );
    const screen = await renderApp(page);
    const address = screen.getByRole("textbox", { name: "Adresse de l'API" });
    const add = screen.getByRole("button", { name: "Ajouter" });
    await screen.getByRole("textbox", { name: "Nom" }).fill("Staging");
    await screen
      .getByLabelText("Clé d'administration")
      .fill("a-key-of-the-admin-api-for-the-tests-only");

    for (const value of ["", "localhost 3000"]) {
      await address.fill(value);
      await add.click();
      await expect
        .element(address, { timeout: 2000 })
        .toHaveAccessibleDescription(/Une adresse en http:\/\/ ou https:\/\/$/);
      await expect.element(add).not.toHaveAttribute("aria-disabled", "true");
    }
    expect(sent).toBe(false);
  });

  it("removes an environment in two clicks", async () => {
    let projects = [project];
    let removed = false;
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      http.delete("*/projects/:projectId/environments/:environmentId", ({ params }) => {
        removed = params.environmentId === PRODUCTION;
        projects = [{ ...project, environments: [project.environments[0]!] }];
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: "Retirer l'environnement Production…" }).click();
    await screen.getByRole("button", { name: "Retirer Production" }).click();

    await expect.poll(() => removed).toBe(true);
    await expect
      .poll(
        () =>
          screen.getByRole("main").getByRole("heading", { name: "Production" }).elements().length,
      )
      .toBe(0);
  });

  it("brings the confirmation of a removal in with a short fade, the card grown at once", async () => {
    const screen = await renderApp(page);
    // The motion of the app, which the other tests turn off.
    delete document.documentElement.dataset.motionOff;
    const main = screen.getByRole("main");

    await main.getByRole("button", { name: "Retirer l'environnement Local…" }).click();

    const confirm = main.getByRole("button", { name: "Retirer Local" });
    // The focus on it at once: nothing waits for the fade.
    await expect.element(confirm).toHaveFocus();
    const block = confirm.element().parentElement!;
    const [entrance, ...others] = settling();
    expect(others).toEqual([]);
    expect((entrance?.effect as KeyframeEffect | undefined)?.target).toBe(block);
    entrance!.pause();
    entrance!.currentTime = 0;
    expect(getComputedStyle(block).opacity).toBe("0");
    expect(getComputedStyle(block).scale).toBe("0.97");
    entrance!.play();
    await expect.poll(settling).toEqual([]);
  });

  it("grows only the card that asks for a removal, never the one beside it", async () => {
    onTestFinished(() => browser.viewport(1280, 800));
    for (const [width, height] of [
      [1440, 900],
      [1024, 768],
    ] as const) {
      await browser.viewport(width, height);
      const screen = await renderApp(page);
      const main = screen.getByRole("main");
      const card = (name: string) =>
        main.getByRole("heading", { name, level: 2 }).element().closest("li")!;
      await expect.element(main.getByText(/Clé refusée/)).toBeVisible();
      const before = card("Production").getBoundingClientRect();
      expect(card("Local").getBoundingClientRect().top, `side by side at ${width}`).toBeCloseTo(
        before.top,
        0,
      );

      await main.getByRole("button", { name: "Retirer l'environnement Local…" }).click();

      await expect.element(main.getByRole("button", { name: "Retirer Local" })).toBeVisible();
      expect(card("Local").getBoundingClientRect().height).toBeGreaterThan(before.height);
      expect(card("Production").getBoundingClientRect().height, `at ${width}`).toBeCloseTo(
        before.height,
        0,
      );
      await screen.unmount();
    }
  });

  it("only fades the confirmation in, in place, when the viewer asks for less motion", async () => {
    await cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    onTestFinished(async () => {
      await cdp().send("Emulation.setEmulatedMedia", { features: [] });
    });
    const screen = await renderApp(page);
    delete document.documentElement.dataset.motionOff;
    const main = screen.getByRole("main");

    await main.getByRole("button", { name: "Retirer l'environnement Local…" }).click();

    const confirm = main.getByRole("button", { name: "Retirer Local" });
    await expect.element(confirm).toHaveFocus();
    const block = confirm.element().parentElement!;
    const [entrance] = settling();
    entrance!.pause();
    entrance!.currentTime = 0;
    expect(getComputedStyle(block).opacity).toBe("0");
    expect(getComputedStyle(block).scale).toBe("1");
  });

  it("keeps the size of the other buttons of a card on a phone as it asks for a removal", async () => {
    await browser.viewport(390, 844);
    onTestFinished(() => browser.viewport(1280, 800));
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    const widths = () =>
      ["Vue d'ensemble de Local", "Les runs de Local"].map(
        (name) => main.getByRole("button", { name }).element().getBoundingClientRect().width,
      );
    await expect.element(main.getByRole("button", { name: "Les runs de Local" })).toBeVisible();
    const before = widths();

    await main.getByRole("button", { name: "Retirer l'environnement Local…" }).click();
    await expect.element(main.getByRole("button", { name: "Retirer Local" })).toBeVisible();

    const after = widths();
    expect(after.map((width, index) => Math.abs(width - before[index]!))).toEqual([0, 0]);
  });

  it("keeps the focus in the card: on « Retirer X » as it asks, on « Retirer… » when kept, on the heading once removed", async () => {
    let projects = [project];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      http.delete("*/projects/:projectId/environments/:environmentId", () => {
        projects = [{ ...project, environments: [project.environments[0]!] }];
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    const ask = main.getByRole("button", { name: "Retirer l'environnement Production…" });
    const confirm = main.getByRole("button", { name: "Retirer Production" });

    await ask.click();
    await expect.element(confirm).toHaveFocus();
    await main.getByRole("button", { name: "Garder l'environnement Production" }).click();
    await expect.element(ask).toHaveFocus();

    // To the end from the keyboard: the focus never falls to the document.
    await userEvent.keyboard("{Enter}");
    await expect.element(confirm).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => main.getByRole("heading", { name: "Production" }).elements().length)
      .toBe(0);
    await expect.element(main.getByRole("heading", { name: "Boutique", level: 1 })).toHaveFocus();
  });

  it("keeps the keys of the console working while the focus is on the button of a removal under way", async () => {
    let answer = () => {};
    onTestFinished(() => answer());
    worker.use(
      http.delete("*/projects/:projectId/environments/:environmentId", async () => {
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await main.getByRole("button", { name: "Retirer l'environnement Production…" }).click();
    const confirm = main.getByRole("button", { name: "Retirer Production" });
    await confirm.click();
    // Disabled while the platform removes it, it keeps the focus.
    await expect.element(confirm).toHaveAttribute("aria-disabled", "true");
    await expect.element(confirm).toHaveFocus();

    await userEvent.keyboard("{Control>}k{/Control}");
    await expect.element(screen.getByRole("combobox")).toBeVisible();
  });

  it("says when an environment could not be removed, and keeps it, the focus on its button", async () => {
    worker.use(
      http.delete("*/projects/:projectId/environments/:environmentId", () =>
        HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await main.getByRole("button", { name: "Retirer l'environnement Production…" }).click();
    await main.getByRole("button", { name: "Retirer Production" }).click();

    await expect
      .element(main.getByRole("alert"))
      .toHaveTextContent("L'environnement n'a pas pu être retiré : réessayez.");
    await expect.element(main.getByRole("heading", { name: "Production", level: 2 })).toBeVisible();
    await expect.element(main.getByRole("button", { name: "Retirer Production" })).toHaveFocus();
  });

  it("takes an environment already gone (404) for removed, without asking to try again", async () => {
    // Removed in another tab once this one read the projects.
    let reads = 0;
    worker.use(
      http.get("*/projects", () => {
        reads += 1;
        return HttpResponse.json({
          projects: [
            reads === 1 ? project : { ...project, environments: [project.environments[0]!] },
          ],
        });
      }),
      http.delete("*/projects/:projectId/environments/:environmentId", () =>
        HttpResponse.json({ statusCode: 404, message: "Not Found" }, { status: 404 }),
      ),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await main.getByRole("button", { name: "Retirer l'environnement Production…" }).click();
    await main.getByRole("button", { name: "Retirer Production" }).click();

    await expect
      .element(main.getByRole("heading", { name: "Production", level: 2 }))
      .not.toBeInTheDocument();
    expect(main.getByRole("alert").query()).toBeNull();
  });

  it("removes the card of an environment removed though the projects cannot be read again", async () => {
    let removed = false;
    worker.use(
      http.get("*/projects", () =>
        removed
          ? new HttpResponse(null, { status: 503 })
          : HttpResponse.json({ projects: [project] }),
      ),
      http.delete("*/projects/:projectId/environments/:environmentId", () => {
        removed = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await main.getByRole("button", { name: "Retirer l'environnement Production…" }).click();
    await main.getByRole("button", { name: "Retirer Production" }).click();

    await expect
      .element(main.getByRole("heading", { name: "Production", level: 2 }))
      .not.toBeInTheDocument();
    await expect.element(main.getByRole("heading", { name: "Local", level: 2 })).toBeVisible();
    expect(main.getByRole("alert").query()).toBeNull();
    // The re-read that failed is said, for a reason of the tool, not of an environment.
    const notice = main.getByText(/Le projet n'a pas pu être relu/);
    await expect.element(notice).toBeVisible();
    expect(notice.element().closest('[role="status"]')?.textContent).toBe(
      "Le projet n'a pas pu être relu : il est montré tel qu'il était. Le serveur de l'outil a renvoyé une erreur, ou n'a pas répondu.",
    );
  });

  it("keeps the page, and what is typed in it, when the projects fail to load again", async () => {
    let down = false;
    worker.use(
      http.get("*/projects", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json({ projects: [project] }),
      ),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("main").getByRole("heading", { name: "Local", level: 2 }))
      .toBeVisible();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Staging");

    down = true;
    // Back to the tab: what is shown is read again.
    focusManager.setFocused(true);

    await expect
      .poll(() => screen.queryClient.getQueryState(getListProjectsQueryKey())?.status)
      .toBe("error");
    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toHaveValue("Staging");
  });

  it("says a project that does not exist", async () => {
    const screen = await renderApp(`/projects/${LOCAL}`);

    await expect.element(screen.getByRole("heading", { name: "Projet introuvable" })).toBeVisible();
  });
});
