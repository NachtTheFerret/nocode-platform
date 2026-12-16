// The styles of the app: the rows of the timeline are as tall as they say (2rem).
import "./styles.css";
import { focusManager } from "@tanstack/react-query";
import { delay, HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page as browser, userEvent } from "vitest/browser";

import { getReadEnvironmentRunQueryKey } from "#src/api/generated/api";
import {
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentStepMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminRun } from "#src/api/generated/api.schemas";
import { JsonPreview } from "#src/components/json-preview";
import { axisOf, RunTimeline } from "#src/components/run-timeline";
import { POLL_MS } from "#src/lib/polling";
import { applyPreferences, getPreferences } from "#src/lib/preferences";
import {
  LOCAL,
  localRepository,
  OTHER_RUN,
  project,
  PROJECT,
  RUN,
  run,
  step,
  workflows,
} from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentRunMockHandler(run),
  getReadEnvironmentStepMockHandler(step),
);

const page = `/projects/boutique/environments/local/runs/${RUN}`;
const runPath = "*/projects/:projectId/environments/:environmentId/runs/:runId";
const stepPath = `${runPath}/steps/:key`;
const iso = (time: number) => new Date(time).toISOString();

/** The section of the page that holds a value, by the title of its block. */
const blockOf = (title: string) =>
  [...document.querySelectorAll("h3")]
    .find((heading) => heading.textContent === title)
    ?.closest("section") ?? null;

describe("the page of a run", () => {
  it("shows everything the admin API says of it: its dates, its key, its trigger, why it failed", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await expect
      .element(main.getByRole("heading", { name: /fulfill-order/, level: 1 }))
      .toBeVisible();
    await expect.element(main.getByText("fulfill-order:o-1")).toBeVisible();
    await expect.element(main.getByText("order.created")).toBeVisible();
    await expect
      .element(main.getByText(/Échoué à l'étape label après 3 essais : answered 500/))
      .toBeVisible();
  });

  it("lays its steps on a timeline, a compensation told apart, and filters them by role", async () => {
    const screen = await renderApp(page);
    const timeline = screen.getByRole("table", { name: "Étapes du run" });

    await expect.element(timeline.getByRole("row").nth(1)).toMatchTextContent(/reserve/);
    await expect.element(timeline.getByRole("img", { name: "Compensation" })).toBeVisible();
    const chips = screen.getByRole("group", { name: "Rôle des étapes" }).getByRole("button");
    await expect.element(chips.first()).toMatchTextContent(/Étape/);
    // Named by its word and its count: its icon is only seen.
    await screen.getByRole("button", { name: "Compensation 1", exact: true }).click();
    await expect.poll(() => timeline.getByRole("row").elements().length).toBe(2);
    // The chip clicked stays under the pointer: the chips keep their order.
    await expect.element(chips.first()).toMatchTextContent(/Étape/);
    await expect.element(chips.nth(1)).toHaveAttribute("aria-pressed", "true");
  });

  it("says in its legend what the bars draw, and nothing of the hours of the attempts", async () => {
    const screen = await renderApp(page);

    await expect.element(screen.getByText("Sommeil, jusqu'au réveil")).toBeVisible();
    expect(screen.getByText(/heures de chaque essai/).query()).toBeNull();
  });

  it("opens the step that failed, with what it worked on and its error", async () => {
    const screen = await renderApp(page);

    await expect.element(screen.getByRole("heading", { name: "label", level: 2 })).toBeVisible();
    await expect.element(screen.getByText("Ce sur quoi elle a travaillé")).toBeVisible();
    await expect.element(screen.getByText(/carrier\.example\/labels"/).first()).toBeVisible();
    await expect.element(screen.getByText("Son erreur")).toBeVisible();
    // In CodeMirror, not only in the coloured text shown while it loads.
    await expect
      .poll(
        () => blockOf("Ce sur quoi elle a travaillé")?.querySelector(".cm-content")?.textContent,
      )
      .toMatch(/carrier\.example\/labels/);
    // Each value is named by its title, for whom tabs into it.
    await expect
      .element(screen.getByRole("textbox", { name: "Ce sur quoi elle a travaillé" }))
      .toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Entrée" })).toBeVisible();
  });

  it("shows what a step worked on and what it gave under two tabs, on what it gave first", async () => {
    worker.use(
      getReadEnvironmentStepMockHandler(({ params }) => ({
        ...step,
        key: String(params.key),
        status: "completed",
        error: null,
        input: { step: String(params.key) },
        output: { given: String(params.key) },
      })),
    );
    const screen = await renderApp(`${page}?step=reserve`);
    const values = screen.getByRole("tablist", { name: "Valeurs de l'étape" });

    await expect
      .element(values.getByRole("tab", { name: "Sortie" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("Ce qu'elle a rendu")).toBeVisible();
    expect(screen.getByText("Ce sur quoi elle a travaillé").query()).toBeNull();

    await values.getByRole("tab", { name: "Entrée" }).click();
    await expect.element(screen.getByText("Ce sur quoi elle a travaillé")).toBeVisible();
    expect(screen.getByText("Ce qu'elle a rendu").query()).toBeNull();
    // The tab picked holds from step to step, though the next one gave something too.
    await screen.router.navigate({ to: ".", search: { step: "label" }, replace: true });
    await expect
      .poll(() => blockOf("Ce sur quoi elle a travaillé")?.textContent)
      .toContain('"label"');
    expect(screen.getByText("Ce qu'elle a rendu").query()).toBeNull();
  });

  it("opens a failed step on what it worked on, says it gave nothing, and keeps its error in sight", async () => {
    const screen = await renderApp(page);
    const values = screen.getByRole("tablist", { name: "Valeurs de l'étape" });

    await expect
      .element(values.getByRole("tab", { name: "Entrée" }))
      .toHaveAttribute("aria-selected", "true");
    await values.getByRole("tab", { name: "Sortie" }).click();
    await expect.element(screen.getByText("Elle a échoué sans rien rendre.")).toBeVisible();
    await expect.element(screen.getByText("Son erreur")).toBeVisible();
  });

  it("says a running step gave nothing yet", async () => {
    const reserve = run.steps[0]!;
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        status: "running",
        finishedAt: null,
        error: null,
        steps: [{ ...reserve, status: "running", finishedAt: null }],
      }),
      getReadEnvironmentStepMockHandler({
        ...step,
        key: "reserve",
        status: "running",
        finishedAt: null,
        error: null,
      }),
    );
    const screen = await renderApp(`${page}?step=reserve`);
    const values = screen.getByRole("tablist", { name: "Valeurs de l'étape" });

    await values.getByRole("tab", { name: "Sortie" }).click();
    await expect.element(screen.getByText("Elle n'a encore rien rendu.")).toBeVisible();
  });

  it("draws no tabs for a step with neither input nor output", async () => {
    worker.use(
      getReadEnvironmentStepMockHandler({
        ...step,
        key: "paid",
        kind: "wait",
        role: "wait",
        status: "completed",
        attempts: 1,
        wakeAt: "2026-11-17T10:00:00.000Z",
        finishedAt: "2026-11-10T10:00:05.000Z",
        input: null,
        output: null,
        error: null,
        event: "payment.received",
      }),
    );
    const screen = await renderApp(`${page}?step=paid`);

    await expect.element(screen.getByText("payment.received")).toBeVisible();
    expect(screen.getByRole("tablist", { name: "Valeurs de l'étape" }).query()).toBeNull();
  });

  it("goes from one tab of the values to the other with the arrows", async () => {
    const screen = await renderApp(page);
    const values = screen.getByRole("tablist", { name: "Valeurs de l'étape" });
    await expect.element(values.getByRole("tab", { name: "Entrée" })).toBeVisible();

    values.getByRole("tab", { name: "Entrée" }).element().focus();
    await userEvent.keyboard("{ArrowRight}");

    await expect.element(values.getByRole("tab", { name: "Sortie" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Elle a échoué sans rien rendre.")).toBeVisible();
  });

  it("opens an emission, whose key the URL carries encoded", async () => {
    const key = "label.emit:order.labelled#1";
    const asked: string[] = [];
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        steps: [...run.steps, { ...run.steps[0]!, key, role: "emit" }],
      }),
      // As the platform reads its path: the last segment, decoded once.
      http.get(stepPath, ({ request }) => {
        const path = new URL(request.url).pathname;
        asked.push(path);
        return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1)) === key
          ? HttpResponse.json({
              ...step,
              key,
              role: "emit",
              status: "completed",
              attempts: 1,
              input: null,
              output: { occurrenceId: "0198f0b2-0000-7000-8000-0000000000bb" },
              error: null,
            })
          : HttpResponse.json({ statusCode: 404, message: "No such step" }, { status: 404 });
      }),
    );
    const screen = await renderApp(page);

    await screen.getByTitle(key, { exact: true }).click();

    await expect.element(screen.getByRole("heading", { name: key, level: 2 })).toBeVisible();
    await expect.element(screen.getByText("Ce qu'elle a rendu"), { timeout: 1500 }).toBeVisible();
    expect(asked.at(-1)).toMatch(/\/steps\/label\.emit%3Aorder\.labelled%231$/);
  });

  it("reads a step that moves until it is read as ended, as its run says", async () => {
    let runReads = 0;
    let stepReads = 0;
    const reserve = run.steps[0]!;
    worker.use(
      getReadEnvironmentRunMockHandler(() => {
        runReads += 1;
        return runReads === 1
          ? {
              ...run,
              status: "running",
              finishedAt: null,
              error: null,
              steps: [{ ...reserve, status: "running", finishedAt: null }],
            }
          : { ...run, status: "completed", error: null, steps: [reserve] };
      }),
      getReadEnvironmentStepMockHandler(async () => {
        stepReads += 1;
        if (stepReads === 1) {
          // Its next read then falls after that of the run which finds it ended.
          await delay(500);
          return { ...step, key: "reserve", status: "running", finishedAt: null, error: null };
        }
        return { ...step, key: "reserve", status: "completed", error: null, output: { count: 1 } };
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(`${page}?step=reserve`);

    await expect.element(screen.getByText("Ce sur quoi elle a travaillé")).toBeVisible();
    await clock.until(() => screen.getByText("Ce qu'elle a rendu").query(), POLL_MS.run);
    expect(runReads).toBeGreaterThan(1);
  });

  it("measures a step that runs with the clock of the engine, as its timeline does", async () => {
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        status: "running",
        createdAt: "2030-01-01T00:00:00.000Z",
        finishedAt: null,
        error: null,
        // The browser is years behind the clock of Postgres.
        now: "2030-01-01T00:00:01.200Z",
        steps: [
          {
            ...run.steps[0]!,
            status: "running",
            startedAt: "2030-01-01T00:00:00.000Z",
            finishedAt: null,
          },
        ],
      }),
      getReadEnvironmentStepMockHandler({
        ...step,
        key: "reserve",
        status: "running",
        error: null,
      }),
    );
    const screen = await renderApp(`${page}?step=reserve`);

    await expect
      .element(screen.getByRole("region", { name: "reserve" }))
      .toMatchTextContent(/En cours · 1,2 s/);
  });

  it("says how a wait ended: given up at its deadline, or answered", async () => {
    const wait = {
      ...step,
      key: "paid",
      kind: "wait",
      role: "wait" as const,
      status: "completed",
      attempts: 1,
      // The engine leaves its deadline once it is over.
      wakeAt: "2026-11-17T10:00:00.000Z",
      finishedAt: "2026-11-10T10:00:05.000Z",
      input: null,
      error: null,
      event: "payment.received",
    };
    worker.use(getReadEnvironmentStepMockHandler(wait));
    const screen = await renderApp(`${page}?step=paid`);

    await expect.element(screen.getByText("payment.received")).toBeVisible();
    await expect.element(screen.getByText("aucune : délai dépassé")).toBeVisible();
    expect(screen.getByText("pas encore").query()).toBeNull();
    expect(screen.getByText("Abandonne").query()).toBeNull();

    worker.use(
      getReadEnvironmentStepMockHandler({
        ...wait,
        matchedOccurrenceId: "0198f0b2-0000-7000-8000-0000000000cc",
        output: { paid: true },
      }),
    );
    await screen.queryClient.invalidateQueries();
    await expect
      .element(screen.getByText("0198f0b2-0000-7000-8000-0000000000cc", { exact: true }))
      .toBeVisible();
    expect(screen.getByText("Abandonne").query()).toBeNull();
  });

  it("announces a fold in French", async () => {
    await renderApp(page);
    await expect.poll(() => blockOf("Entrée")?.querySelector(".cm-content")).toBeTruthy();
    const block = blockOf("Entrée")!;
    // CodeMirror clears what it announced 200 ms later: each announcement is kept as it comes.
    const announced: string[] = [];
    new MutationObserver(() =>
      announced.push(block.querySelector(".cm-announced")!.textContent),
    ).observe(block.querySelector(".cm-announced")!, { childList: true, subtree: true });

    block.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{Home}{/Control}");
    await userEvent.keyboard("{Control>}{Shift>}[BracketLeft]{/Shift}{/Control}");

    await expect.poll(() => announced).toContain("Lignes repliées 1 à 3.");
  });

  it("counts the steps of the flow and their attempts, not its emissions nor its compensations", async () => {
    const emissions = [0, 1, 2, 3].map((index) => ({
      ...run.steps[0]!,
      key: `label.emit:order.labelled#${index}`,
      role: "emit" as const,
    }));
    const counted = { ...run, steps: [...run.steps, ...emissions] };
    worker.use(getReadEnvironmentRunMockHandler(counted));
    const screen = await renderApp(page);
    const fact = () =>
      screen.getByText("Étapes · essais").element().nextElementSibling?.textContent;

    // reserve, 1 attempt, and label, 3.
    await expect.poll(fact).toBe("2 · 4");

    worker.use(getReadEnvironmentRunMockHandler({ ...counted, truncated: true }));
    await screen.queryClient.invalidateQueries();
    await expect.poll(fact).toBe("au moins 2 · au moins 4");
  });

  // Beside « Durée totale 4,6 s », the timeline said « 10,1 s » and the steps « 0 · 0 » while a
  // sleep ran (test of 2026-12-13).
  it("counts the pauses of a sleeping run, and says its wake as one, never as a longer total", async () => {
    const asleep: AdminRun = {
      ...run,
      status: "sleeping",
      finishedAt: null,
      error: null,
      wakeAt: "2026-11-10T10:00:10.100Z",
      now: "2026-11-10T10:00:04.600Z",
      steps: [
        ...run.steps,
        {
          key: "nap",
          kind: "sleep",
          role: "sleep",
          status: "sleeping",
          attempts: 1,
          wakeAt: "2026-11-10T10:00:10.100Z",
          startedAt: "2026-11-10T10:00:01.200Z",
          finishedAt: null,
          error: null,
        },
      ],
    };
    worker.use(getReadEnvironmentRunMockHandler(asleep));
    const screen = await renderApp(page);
    const fact = () =>
      screen.getByText("Étapes · essais").element().nextElementSibling?.textContent;

    await expect.poll(fact).toBe("2 · 4 + 1 pause");
    const header = screen.getByRole("columnheader", { name: /Début/ });
    await expect.element(header).toMatchTextContent(/réveil à 10,1\s?s/);
  });

  // « regrouper » (Dormir 1m) read « 2 min » once its run, paused past its wake, was resumed
  // (test of 2026-12-13, J28).
  it("gives a sleep the length it slept, and says how much later its run went on (J28)", async () => {
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        status: "completed",
        error: null,
        finishedAt: "2026-11-10T10:02:00.200Z",
        steps: [
          run.steps[0]!,
          {
            key: "regrouper",
            kind: "sleep",
            role: "sleep",
            status: "completed",
            attempts: 1,
            wakeAt: "2026-11-10T10:01:00.100Z",
            startedAt: "2026-11-10T10:00:00.100Z",
            finishedAt: "2026-11-10T10:02:00.100Z",
            error: null,
          },
        ],
      }),
    );
    const screen = await renderApp(page);
    const row = screen
      .getByRole("table", { name: "Étapes du run" })
      .getByRole("row")
      .filter({ hasText: "regrouper" });

    await expect.element(row).toMatchTextContent(/1 min/);
    expect(row.element().textContent).not.toMatch(/2 min/);
    await row.click();
    await expect
      .element(screen.getByText(/^A dormi 1 min ; son run n'a continué que 1 min après son réveil/))
      .toBeVisible();
  });

  // « Réessayer » started « label » again: its first attempts, and why they failed, were gone
  // from the page (test of 2026-12-13, J31).
  it("says the attempts of a step before each retry, and why they failed (J31)", async () => {
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        retries: [
          {
            at: "2026-11-10T09:59:00.000Z",
            steps: [
              {
                key: "label",
                attempts: 3,
                startedAt: "2026-11-10T09:58:00.000Z",
                finishedAt: "2026-11-10T09:58:01.000Z",
                error: { name: "TypeError", message: "fetch failed" },
              },
            ],
          },
        ],
      }),
    );
    const screen = await renderApp(page);
    const fact = () =>
      screen.getByText("Étapes · essais").element().nextElementSibling?.textContent;

    await expect.poll(fact).toBe("2 · 4 + 3 essais avant la reprise");
    await screen
      .getByRole("table", { name: "Étapes du run" })
      .getByRole("row")
      .filter({ hasText: "label" })
      .first()
      .click();
    const step = screen.getByRole("region", { name: "label" });
    await expect.element(step.getByText(/3 essais \(6 en tout\)/)).toBeVisible();
    await expect
      .element(
        step.getByText(/^Avant la reprise du .* : 3 essais, le dernier en échec : fetch failed\.$/),
      )
      .toBeVisible();
  });

  // It said « 1 essai » of a step a redeploy had cut, and nothing of the mail sent twice.
  it("says a step was done again after the application stopped in it (L10)", async () => {
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        steps: run.steps.map((step) =>
          step.key === "label" ? { ...step, interruptions: 2 } : { ...step, interruptions: 0 },
        ),
      }),
    );
    const screen = await renderApp(page);
    const rows = screen.getByRole("table", { name: "Étapes du run" }).getByRole("row");
    const label = rows.filter({ hasText: "label" }).first();
    await expect
      .element(label.getByRole("cell").nth(1))
      .toHaveTextContent("3Refaite 2 fois après un arrêt de l'application");
    await expect
      .element(
        rows
          .filter({ hasText: "reserve" })
          .first()
          .getByText(/Refaite/),
      )
      .not.toBeInTheDocument();

    await label.click();
    await expect
      .element(
        screen
          .getByRole("region", { name: "label" })
          .getByText(
            "Refaite 2 fois : l'application s'est arrêtée avant la fin de l'étape. Un envoi ou un paiement déjà parti a pu partir de nouveau.",
          ),
      )
      .toBeVisible();
  });

  // A relaunch said « Déclenché par : un appel », and the run it came from said nothing of it
  // (test of 2026-12-13, J38).
  it("says the run a relaunch comes from, and the runs that relaunch it, each a link (J38)", async () => {
    const origin = "01a271a3-0000-7000-8000-000000000001";
    const later = "02b382b4-0000-7000-8000-000000000002";
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        trigger: null,
        relaunchOf: origin,
        relaunches: [{ id: later, status: "completed", createdAt: "2026-11-10T10:05:00.000Z" }],
      }),
    );
    const screen = await renderApp(page);
    const fact = (label: string) =>
      screen.getByText(label, { exact: true }).element().nextElementSibling?.textContent;

    await expect.poll(() => fact("Déclenché par")).toBe("relance de 01a271a3…0001");
    expect(fact("Relances")).toBe("02b382b4…0002 · Terminé");
    await screen.getByRole("link", { name: "02b382b4…0002" }).click();
    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe(`/projects/boutique/environments/local/runs/${later}`);
  });

  it("says the run whose turn it waits for, a link, when its workflow runs one at a time (K19)", async () => {
    const ahead = "01a271a3-0000-7000-8000-000000000001";
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        status: "pending",
        wakeAt: null,
        turn: {
          value: '"van"',
          behind: { id: ahead, status: "running", createdAt: "2026-11-10T09:00:00.000Z" },
        },
      }),
    );
    const screen = await renderApp(page);

    await expect.element(screen.getByText(/^Attend son tour derrière le run/)).toBeVisible();
    const fact = screen.getByText("Attend son tour après", { exact: true });
    expect(fact.element().nextElementSibling?.textContent).toBe("01a271a3…0001 · En cours");
    await screen.getByRole("link", { name: "01a271a3…0001" }).click();
    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe(`/projects/boutique/environments/local/runs/${ahead}`);
  });

  it("says a run no relaunch came from as before, and none relaunching it (J38)", async () => {
    worker.use(getReadEnvironmentRunMockHandler({ ...run, relaunchOf: null, relaunches: [] }));
    const screen = await renderApp(page);
    const fact = (label: string) =>
      screen.getByText(label, { exact: true }).element().nextElementSibling?.textContent;

    await expect.poll(() => fact("Déclenché par")).toBe("order.created");
    expect(fact("Relances")).toBe("aucune");
  });

  it("keeps the folds of the raw answer while a run that waits is read again", async () => {
    let reads = 0;
    worker.use(
      getReadEnvironmentRunMockHandler(() => {
        reads += 1;
        return {
          ...run,
          status: "waiting",
          finishedAt: null,
          error: null,
          wakeAt: "2026-11-17T10:00:00.000Z",
          // The clock of Postgres moves on with each read.
          now: iso(Date.parse("2026-11-10T12:00:00.000Z") + reads * 2000),
        };
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const values = screen.getByRole("region", { name: "Valeurs du run" });
    await values.getByRole("button", { name: "Réponse brute de l'API" }).click();
    await expect.poll(() => values.element().querySelector(".cm-editor")).toBeTruthy();
    const folds = () => values.element().querySelectorAll(".cm-foldPlaceholder").length;
    /** How many answers of the run the page has taken in. */
    const taken = () =>
      screen.queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => JSON.stringify(query.queryKey).includes(RUN))
        .reduce((most, query) => Math.max(most, query.state.dataUpdateCount), 0);

    await values.getByRole("button", { name: "Tout replier" }).click();
    await expect.poll(folds).toBeGreaterThan(0);
    const before = taken();
    // Two answers more, each with another clock of Postgres: the raw answer changed under the folds.
    await clock.until(() => taken() > before + 1, POLL_MS.run);
    await new Promise((resolve) => requestAnimationFrame(resolve));

    expect(folds()).toBeGreaterThan(0);
  });

  it("gives each step blocks of its own: the folds of one are not those of the next", async () => {
    worker.use(
      getReadEnvironmentStepMockHandler(({ params }) => ({
        ...step,
        key: String(params.key),
        status: "completed",
        error: null,
        input: { step: String(params.key), items: [1, 2, 3], address: { city: "Lyon" } },
      })),
    );
    const screen = await renderApp(`${page}?step=reserve`);
    const input = () => blockOf("Ce sur quoi elle a travaillé");
    const folds = () => input()?.querySelectorAll(".cm-foldPlaceholder").length ?? -1;
    const shown = () => input()?.querySelector(".cm-content")?.textContent ?? "";
    await expect.poll(shown).toContain('"reserve"');
    // Both steps read once: the second time, each comes from the cache, at once.
    await screen.router.navigate({ to: ".", search: { step: "label" }, replace: true });
    await expect.poll(shown).toContain('"label"');

    input()!.querySelector<HTMLButtonElement>('button[aria-label="Tout replier"]')!.click();
    await expect.poll(folds).toBeGreaterThan(0);
    await screen.router.navigate({ to: ".", search: { step: "reserve" }, replace: true });
    await expect.poll(shown).toContain('"reserve"');

    expect(folds()).toBe(0);
  });

  it("draws the compressed gaps under the header of the page, not over it", async () => {
    const start = Date.parse("2026-11-10T10:00:00.000Z");
    const steps = Array.from({ length: 40 }, (_, index) => {
      const at = start + index * 60_100;
      return [
        { ...run.steps[0]!, key: `work.${index}`, startedAt: iso(at), finishedAt: iso(at + 100) },
        {
          ...run.steps[0]!,
          key: `nap.${index}`,
          kind: "sleep",
          role: "sleep" as const,
          wakeAt: iso(at + 60_100),
          startedAt: iso(at + 100),
          finishedAt: iso(at + 60_100),
        },
      ];
    }).flat();
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        status: "completed",
        error: null,
        createdAt: iso(start),
        finishedAt: iso(start + 40 * 60_100),
        steps,
      }),
    );
    // A screen where the bars of the timeline are in view.
    const [width, height] = [window.innerWidth, window.innerHeight];
    await browser.viewport(1280, 800);
    onTestFinished(() => browser.viewport(width, height));
    // Room to scroll: the timeline is a box of its own, and the page under it is short.
    document.body.style.paddingBottom = "100vh";
    onTestFinished(() => {
      document.body.style.removeProperty("padding-bottom");
    });
    const screen = await renderApp(page);
    const timeline = screen.getByRole("table", { name: "Étapes du run" });
    await expect.element(timeline.getByRole("row").nth(2)).toBeVisible();
    const header = document.querySelector("header")!;
    // A gap the screen shows: the timeline may be wider than it.
    const mark = [...timeline.element().querySelectorAll<HTMLElement>("[data-gap]")].find(
      (gap) => gap.getBoundingClientRect().right < window.innerWidth,
    )!;

    // The timeline scrolled up to the header: the gaps now pass under it.
    window.scrollBy(0, timeline.element().getBoundingClientRect().top + 200);
    await expect.poll(() => mark.getBoundingClientRect().top).toBeLessThan(0);
    const { bottom } = header.getBoundingClientRect();
    const x = mark.getBoundingClientRect().left + mark.getBoundingClientRect().width / 2;

    // The layer of the gaps lets clicks through, and so does elementFromPoint: let it catch the
    // point, so that what is drawn on top answers.
    (mark.closest("[aria-hidden]") as HTMLElement).style.pointerEvents = "auto";

    expect(header.contains(document.elementFromPoint(x, bottom - 4))).toBe(true);
  });

  it("spaces the rows of a long run as tall as they are, and numbers them", async () => {
    const long: AdminRun = {
      ...run,
      status: "completed",
      error: null,
      steps: Array.from({ length: 250 }, (_, index) => ({
        ...run.steps[0]!,
        key: `item.${index}`,
      })),
    };
    worker.use(getReadEnvironmentRunMockHandler(long));
    const screen = await renderApp(page);
    const timeline = screen.getByRole("table", { name: "Étapes du run" });
    await expect.element(timeline.getByRole("row").nth(2)).toBeVisible();
    try {
      // A viewer who raised the size of the text of the browser.
      document.documentElement.style.fontSize = "20px";
      const pitch = () => {
        const [, first, second] = timeline.getByRole("row").elements();
        const [a, b] = [first!.getBoundingClientRect(), second!.getBoundingClientRect()];
        return Math.round(b.top - a.top - a.height);
      };

      await expect.poll(pitch).toBe(0);
      expect(timeline.getByRole("row").nth(1).element().getAttribute("aria-rowindex")).toBe("2");
      const scroller = timeline.element().querySelector<HTMLElement>(".overflow-y-auto")!;
      scroller.scrollTop = scroller.scrollHeight;
      await expect
        .poll(() => timeline.getByRole("row").elements().at(-1)?.getAttribute("aria-rowindex"))
        .toBe("251");
    } finally {
      applyPreferences(getPreferences());
    }
  });

  it("gives its steps one stop of Tab, the chosen one, and moves between them with the arrows", async () => {
    const screen = await renderApp(page);
    const timeline = screen.getByRole("table", { name: "Étapes du run" });
    const rows = timeline.getByRole("row");
    // The step that failed is chosen: reserve, label, undo:reserve.
    await expect.element(rows.nth(2)).toHaveAttribute("aria-selected", "true");
    expect(rows.elements().filter((row) => row.tabIndex === 0)).toEqual([rows.nth(2).element()]);
    (rows.nth(2).element() as HTMLElement).focus();

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(rows.nth(3)).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    await expect.element(rows.nth(1)).toHaveFocus();
    // Past the ends, it stays.
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(rows.nth(1)).toHaveFocus();
    // One Tab leaves the timeline; Shift Tab comes back to the step that had the focus.
    await userEvent.tab();
    expect(timeline.element().contains(document.activeElement)).toBe(false);
    await userEvent.tab({ shift: true });
    await expect.element(rows.nth(1)).toHaveFocus();
  });

  it("gives a long run one stop of Tab too, and the arrows reach the steps it has not drawn yet", async () => {
    const long: AdminRun = {
      ...run,
      status: "completed",
      error: null,
      steps: Array.from({ length: 250 }, (_, index) => ({
        ...run.steps[0]!,
        key: `item.${index}`,
      })),
    };
    worker.use(getReadEnvironmentRunMockHandler(long));
    const screen = await renderApp(page);
    const timeline = screen.getByRole("table", { name: "Étapes du run" });
    const rows = timeline.getByRole("row");
    await expect.element(rows.nth(1)).toBeVisible();
    // No step is chosen: the first one shown is the stop.
    expect(rows.elements().filter((row) => row.tabIndex === 0)).toEqual([rows.nth(1).element()]);
    (rows.nth(1).element() as HTMLElement).focus();

    await userEvent.keyboard("{ArrowDown>60}");

    await expect
      .poll(() => (document.activeElement as HTMLElement | null)?.getAttribute("aria-rowindex"))
      .toBe("62");
    await userEvent.tab();
    expect(timeline.element().contains(document.activeElement)).toBe(false);
  });

  it("draws the compressed gaps of a long run once, not in every row", async () => {
    // 300 times a step of 100 ms, then a sleep of a minute.
    const start = Date.parse("2026-11-10T10:00:00.000Z");
    const steps = Array.from({ length: 300 }, (_, index) => {
      const at = start + index * 60_100;
      return [
        { ...run.steps[0]!, key: `work.${index}`, startedAt: iso(at), finishedAt: iso(at + 100) },
        {
          ...run.steps[0]!,
          key: `nap.${index}`,
          kind: "sleep",
          role: "sleep" as const,
          wakeAt: iso(at + 60_100),
          startedAt: iso(at + 100),
          finishedAt: iso(at + 60_100),
        },
      ];
    }).flat();
    const long: AdminRun = {
      ...run,
      status: "completed",
      error: null,
      createdAt: iso(start),
      finishedAt: iso(start + 300 * 60_100),
      steps,
    };
    worker.use(getReadEnvironmentRunMockHandler(long));
    const screen = await renderApp(page);
    const timeline = screen.getByRole("table", { name: "Étapes du run" });
    await expect.element(timeline.getByRole("row").nth(2)).toBeVisible();
    const gaps = axisOf(long, Date.parse(long.now!), true).gaps.length;

    expect(gaps).toBeGreaterThan(200);
    expect(timeline.element().querySelectorAll("[data-gap]").length).toBe(gaps);
  });

  it("puts the frames of the project's code first, and folds those of the engine and of Node", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText("Erreur du run")).toBeVisible();
    const error = screen.getByText("Erreur du run").element().closest("section")!;

    await expect
      .poll(() => error.textContent)
      .toContain("apps/api/src/orders/workflows/fulfill-order.ts:48:13");
    // Folded: the frames of the engine and of Node are not shown until asked for.
    expect(error.textContent).not.toContain("runner.ts:211");
    expect(error.textContent).not.toContain("task_queues");
    const engine = screen.getByRole("button", { name: "2 cadres du moteur" }).first();
    await expect.element(engine).toHaveAttribute("aria-expanded", "false");
    await engine.click();
    await expect.poll(() => error.textContent).toContain("runner.ts:211");
    await expect
      .element(screen.getByRole("button", { name: "1 cadre de Node" }).first())
      .toBeVisible();
  });

  it("opens another step from the timeline", async () => {
    let asked = "";
    worker.use(
      getReadEnvironmentStepMockHandler(({ params }) => {
        asked = String(params.key);
        return { ...step, key: "reserve", status: "completed", error: null, output: { count: 1 } };
      }),
    );
    const screen = await renderApp(page);

    await screen.getByRole("table", { name: "Étapes du run" }).getByRole("row").nth(1).click();

    await expect.poll(() => asked).toBe("reserve");
    await expect.element(screen.getByText("Ce qu'elle a rendu")).toBeVisible();
  });

  it("keeps the blocks of a step, dimmed, while the next one loads, instead of a line", async () => {
    worker.use(
      getReadEnvironmentStepMockHandler(async ({ params }) => {
        if (params.key === "reserve") {
          await delay(400);
        }
        return {
          ...step,
          key: String(params.key),
          status: "completed",
          error: null,
          input: { step: String(params.key) },
        };
      }),
    );
    const screen = await renderApp(`${page}?step=label`);
    const input = () => blockOf("Ce sur quoi elle a travaillé");
    await expect.poll(() => input()?.textContent).toContain('"label"');

    await screen.getByRole("table", { name: "Étapes du run" }).getByRole("row").nth(1).click();

    await expect.element(screen.getByRole("heading", { name: "reserve", level: 2 })).toBeVisible();
    expect(input()?.closest("[aria-busy]")).toBeTruthy();
    expect(screen.getByText("Chargement de l'étape…").query()).toBeNull();
    await expect.poll(() => input()?.textContent, { timeout: 2000 }).toContain('"reserve"');
    expect(input()?.closest("[aria-busy]")).toBeNull();
  });

  it("says the error of the run once, when it is that of the step shown", async () => {
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        error: {
          name: "Error",
          message: "answered 500",
          stack: (run.error as { stack: string }).stack,
        },
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(screen.getByText(/Erreur du run : la même que celle de l'étape/))
      .toBeVisible();
    expect(screen.getByRole("heading", { name: "Erreur du run" }).query()).toBeNull();
    await screen.getByRole("button", { name: "L'afficher ici aussi" }).click();
    await expect.element(screen.getByRole("heading", { name: "Erreur du run" })).toBeVisible();
  });

  it("says a run received no input, rather than show an editor of « null »", async () => {
    worker.use(getReadEnvironmentRunMockHandler({ ...run, input: null }));
    const screen = await renderApp(page);

    await expect.element(screen.getByText("Ce run n'a pas reçu d'entrée.")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Entrée" }).query()).toBeNull();
  });

  it("marks a step that a read brought, and none at the first read", async () => {
    let reads = 0;
    worker.use(
      getReadEnvironmentRunMockHandler(() => {
        reads += 1;
        return {
          ...run,
          status: "running",
          finishedAt: null,
          error: null,
          steps: run.steps.slice(0, reads === 1 ? 1 : 2),
        };
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const timeline = screen.getByRole("table", { name: "Étapes du run" });
    await expect.element(timeline.getByRole("row").nth(1)).toBeVisible();

    expect(timeline.element().querySelectorAll("[data-change]")).toHaveLength(0);
    await clock.until(
      () =>
        /label/.test(timeline.element().querySelector('[data-change="added"]')?.textContent ?? ""),
      POLL_MS.run,
    );
  });

  it("says when the journal kept nothing of a step", async () => {
    worker.use(
      getReadEnvironmentStepMockHandler({ ...step, input: null, output: null, error: null }),
    );
    const screen = await renderApp(`${page}?step=label`);

    await expect
      .element(screen.getByText("Le journal n'a rien gardé d'autre de cette étape."))
      .toBeVisible();
  });

  it("reads a run again while it is not finished", async () => {
    let reads = 0;
    worker.use(
      getReadEnvironmentRunMockHandler(() => {
        reads += 1;
        return reads === 1
          ? {
              ...run,
              status: "running",
              finishedAt: null,
              error: null,
              leaseOwner: "worker-9",
              leaseUntil: "2030-01-01T00:00:00.000Z",
            }
          : { ...run, status: "completed", error: null };
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);

    await expect.element(screen.getByText(/En cours par worker-9/)).toBeVisible();
    // Not read again before its interval.
    expect(reads).toBe(1);
    clock.advance(POLL_MS.run);
    await expect.element(screen.getByText("Terminé", { exact: true }).first()).toBeVisible();
    expect(reads).toBe(2);
    // Finished: read no more. A tick of the interval starts its read at once: none is on its way.
    clock.advance(3 * POLL_MS.run);
    expect(
      screen.queryClient.isFetching({
        queryKey: getReadEnvironmentRunQueryKey(PROJECT, LOCAL, RUN),
      }),
    ).toBe(0);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(reads).toBe(2);
  });

  it("reads a finished run and its steps once: neither a step chosen again nor the tab coming back reads them", async () => {
    const asked = { run: 0, steps: [] as string[] };
    worker.use(
      getReadEnvironmentRunMockHandler(() => {
        asked.run += 1;
        return run;
      }),
      getReadEnvironmentStepMockHandler(({ params }) => {
        const key = String(params.key);
        asked.steps.push(key);
        // Each step as its summary in the run says it is, as the engine gives it.
        const summary = run.steps.find((candidate) => candidate.key === key);
        return { ...step, key, status: summary?.status ?? step.status };
      }),
    );
    const screen = await renderApp(page);
    const rows = screen.getByRole("table", { name: "Étapes du run" }).getByRole("row");
    const choose = async (index: number, key: string) => {
      await rows.nth(index).click();
      await expect.element(screen.getByRole("heading", { name: key, level: 2 })).toBeVisible();
      await new Promise((resolve) => setTimeout(resolve, 100));
    };
    await expect.poll(() => asked.steps).toEqual(["label"]);

    await choose(1, "reserve");
    await choose(2, "label");
    await choose(1, "reserve");
    // The tab hidden, then shown again.
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    focusManager.setFocused(undefined);

    expect(asked).toEqual({ run: 1, steps: ["label", "reserve"] });
  });

  it("keeps the focus a navigation gave its heading as the run arrives", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    worker.use(
      http.get(runPath, async () => {
        await held;
        return HttpResponse.json(run);
      }),
    );
    const screen = await renderApp(`/projects/boutique`);
    await expect.element(screen.getByRole("heading", { level: 1, name: "Boutique" })).toBeVisible();

    screen.router.history.push(page);

    const heading = screen.getByRole("heading", { level: 1 });
    await expect.element(heading).toMatchTextContent(/^Run /);
    await expect.element(heading).toHaveFocus();
    release();
    await expect.element(heading).toMatchTextContent(/^fulfill-order/);
    await expect.element(heading).toHaveFocus();
  });

  it("settles the status of the run as a read changes it, and not at the first read", async () => {
    let reads = 0;
    worker.use(
      getReadEnvironmentRunMockHandler(() => {
        reads += 1;
        return reads === 1
          ? { ...run, status: "running", finishedAt: null, error: null }
          : { ...run, status: "completed", error: null };
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    // The motion of the app, which the other tests turn off.
    delete document.documentElement.dataset.motionOff;
    const settling = () =>
      document
        .getAnimations()
        .filter(
          (animation): animation is CSSAnimation =>
            animation instanceof CSSAnimation && animation.animationName === "settle",
        )
        .map((animation) => ((animation.effect as KeyframeEffect).target as Element).textContent);
    await expect.element(screen.getByText("En cours", { exact: true }).first()).toBeVisible();
    expect(settling()).toEqual([]);

    clock.advance(POLL_MS.run);

    await expect.poll(settling).toEqual(["Terminé"]);
  });

  it("keeps the run when reading it again fails, says so, and reads it again", async () => {
    let reads = 0;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () => {
        reads += 1;
        if (reads === 1) {
          return HttpResponse.json({ ...run, status: "running", finishedAt: null, error: null });
        }
        if (reads === 2) {
          return HttpResponse.json(
            { statusCode: 424, problem: "unreachable", message: "did not answer" },
            { status: 424 },
          );
        }
        return HttpResponse.json({ ...run, status: "completed", error: null });
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    await expect.element(screen.getByText("En cours", { exact: true }).first()).toBeVisible();

    const notice = screen.getByText(/Le run n'a pas pu être relu/);
    clock.advance(POLL_MS.run);
    await expect.element(notice).toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: /fulfill-order/, level: 1 }))
      .toBeVisible();
    clock.advance(POLL_MS.run);
    await expect.element(screen.getByText("Terminé", { exact: true }).first()).toBeVisible();
    await expect.element(notice).not.toBeInTheDocument();
  });

  it("says at once a run the environment does not have, and reads it no more", async () => {
    let calls = 0;
    worker.use(
      http.get(runPath, () => {
        calls += 1;
        return HttpResponse.json({ statusCode: 404, message: "Nothing" }, { status: 404 });
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const heading = screen.getByRole("heading", { name: "Run introuvable" });

    await expect.element(heading).toBeVisible();
    // Once: a 4xx is not asked again, neither at once nor at the next intervals.
    expect(calls).toBe(1);
    clock.advance(3 * POLL_MS.run);
    // A tick of the interval starts its read at once: none is on its way.
    expect(
      screen.queryClient.isFetching({
        queryKey: getReadEnvironmentRunQueryKey(PROJECT, LOCAL, RUN),
      }),
    ).toBe(0);
    await new Promise((resolve) => requestAnimationFrame(resolve));

    expect(calls).toBe(1);
    await expect.element(heading).toBeVisible();
  });

  it("offers the list of the runs for a run that is not there, not its row in it", async () => {
    worker.use(
      http.get(runPath, () =>
        HttpResponse.json({ statusCode: 404, message: "Nothing" }, { status: 404 }),
      ),
    );
    const screen = await renderApp(page);
    const back = screen.getByRole("link", { name: "Revenir aux runs" });

    await expect.element(back, { timeout: 1500 }).toBeVisible();
    expect(back.element().getAttribute("href")).toBe(`/projects/boutique/environments/local/runs`);
    expect(screen.getByRole("link", { name: "Dans la liste" }).query()).toBeNull();
  });

  it("says a link whose run id is not one, without blaming the environment", async () => {
    worker.use(
      http.get(runPath, () =>
        HttpResponse.json({ statusCode: 400, message: "runId: Invalid UUID" }, { status: 400 }),
      ),
    );
    const screen = await renderApp(`/projects/boutique/environments/local/runs/0198f0b2`);

    await expect
      .element(
        screen.getByText("Ce lien ne désigne aucun run : son identifiant n'est pas valide."),
        {
          timeout: 1500,
        },
      )
      .toBeVisible();
    expect(screen.getByText("L'outil n'a pas pu lire cet environnement.").query()).toBeNull();
  });

  it("names the tab of a run that is not there, and of one that loads", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    worker.use(
      http.get(runPath, async () => {
        await held;
        return HttpResponse.json({ statusCode: 404, message: "Nothing" }, { status: 404 });
      }),
    );
    await renderApp(page);

    await expect.poll(() => document.title).toBe("Run 0198f0b2…0004 · Local");
    release();
    await expect.poll(() => document.title).toBe("Run introuvable · Local");
  });

  it("asks for a run id that holds an encoded slash as one segment, never for another path", async () => {
    const asked: string[] = [];
    let listed = 0;
    worker.use(
      // As the platform answers an id that is no uuid: 400.
      http.get(runPath, ({ request }) => {
        asked.push(new URL(request.url).pathname);
        return HttpResponse.json(
          { statusCode: 400, message: "runId: Invalid UUID" },
          { status: 400 },
        );
      }),
      getListEnvironmentWorkflowsMockHandler(() => {
        listed += 1;
        return workflows;
      }),
    );
    const screen = await renderApp(`/projects/boutique/environments/local/runs/..%2Fworkflows`);

    await expect
      .element(
        screen.getByText("Ce lien ne désigne aucun run : son identifiant n'est pas valide."),
        { timeout: 1500 },
      )
      .toBeVisible();
    expect(asked).toEqual([`/api/projects/${PROJECT}/environments/${LOCAL}/runs/..%2Fworkflows`]);
    expect(listed).toBe(0);
  });

  it("says at once a step the run does not have", async () => {
    worker.use(
      http.get(stepPath, () =>
        HttpResponse.json({ statusCode: 404, message: "No such step" }, { status: 404 }),
      ),
    );
    const screen = await renderApp(`${page}?step=typo`);

    await expect
      .element(screen.getByText("Ce run n'a pas d'étape avec cette clé."), { timeout: 1500 })
      .toBeVisible();
  });

  it("says what is wrong with an environment that does not answer", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () =>
        HttpResponse.json(
          { statusCode: 424, problem: "unreachable", message: "did not answer" },
          { status: 424 },
        ),
      ),
    );
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("main").getByRole("alert"))
      .toMatchTextContent(/Injoignable/);
  });
});

// The pane of the list shows the values of a run so, and sends to this page for the rest.
describe("the timeline of a run", () => {
  const timeline = () =>
    render(
      <RunTimeline
        run={{
          ...run,
          truncated: true,
          steps: [
            ...run.steps,
            { ...run.steps[0]!, key: "notify", status: "running", finishedAt: null },
          ],
        }}
        now={Date.parse("2026-11-10T12:00:00.000Z")}
        selected={undefined}
        onSelect={() => {}}
      />,
    );
  it("filters its steps by key and by status, and says when none is left", async () => {
    const screen = await timeline();
    const table = screen.getByRole("table", { name: "Étapes du run" });
    await expect.element(table.getByRole("row").nth(4)).toBeVisible();

    await screen.getByRole("searchbox", { name: "Filtrer les étapes par leur clé" }).fill("res");
    await expect.poll(() => table.getByRole("row").elements().length).toBe(3);
    expect(table.element().textContent).toContain("undo:reserve");
    await screen.getByRole("searchbox", { name: "Filtrer les étapes par leur clé" }).fill("");

    const statuses = screen.getByRole("group", { name: "Statut des étapes" });
    await statuses.getByRole("button", { name: /^Échoué/ }).click();
    await expect.poll(() => table.getByRole("row").elements().length).toBe(2);
    expect(table.getByRole("row").nth(1).element().textContent).toMatch(/^label/);

    await screen.getByRole("searchbox", { name: "Filtrer les étapes par leur clé" }).fill("zzz");
    await expect.element(screen.getByText("Aucune étape avec ces filtres.")).toBeVisible();
    // A run given in part says so.
    await expect
      .element(screen.getByText("Seules les 2 000 premières étapes sont montrées."))
      .toBeVisible();
  });

  it("starts the timeline of another run anew, one in the cache too: no filter of the previous one", async () => {
    worker.use(
      getReadEnvironmentRunMockHandler(({ params }) => ({
        ...run,
        id: String(params.runId),
        workflow: params.runId === OTHER_RUN ? "ship-order" : run.workflow,
      })),
    );
    const runsPage = `/projects/boutique/environments/local/runs`;
    const screen = await renderApp(`${runsPage}/${OTHER_RUN}`);
    await expect
      .element(screen.getByRole("heading", { name: /ship-order/, level: 1 }))
      .toBeVisible();
    await screen.router.navigate({
      to: "/projects/$project/environments/$environment/runs/$runId",
      params: { project: "boutique", environment: "local", runId: RUN },
    });
    await expect
      .element(screen.getByRole("heading", { name: /fulfill-order/, level: 1 }))
      .toBeVisible();
    const field = screen.getByRole("searchbox", { name: "Filtrer les étapes par leur clé" });
    await field.fill("zzz");
    await expect.element(screen.getByText("Aucune étape avec ces filtres.")).toBeVisible();

    // Back to the other run, in the cache: its page shows at once.
    screen.router.history.back();

    await expect
      .element(screen.getByRole("heading", { name: /ship-order/, level: 1 }))
      .toBeVisible();
    await expect.element(field).toHaveValue("");
    expect(screen.getByText("Aucune étape avec ces filtres.").query()).toBeNull();
  });

  it("sorts its steps by key, by duration and by start, and says the order", async () => {
    const screen = await timeline();
    const table = screen.getByRole("table", { name: "Étapes du run" });
    await expect.element(table.getByRole("row").nth(4)).toBeVisible();
    const header = (name: string) =>
      table.getByRole("columnheader").filter({ hasText: name }).element();
    expect(header("Début").getAttribute("aria-sort")).toBe("ascending");

    await screen.getByRole("button", { name: "Trier par Étape" }).click();
    expect(header("Étape").getAttribute("aria-sort")).toBe("ascending");
    expect(header("Début").getAttribute("aria-sort")).toBeNull();
    const byKey = table
      .getByRole("row")
      .elements()
      .slice(1)
      .map((row) => row.textContent ?? "");
    expect(byKey.map((text) => text.slice(0, 5))).toEqual(
      [...byKey].sort((a, b) => a.localeCompare(b)).map((text) => text.slice(0, 5)),
    );
    await screen.getByRole("button", { name: "Trier par Étape" }).click();
    expect(header("Étape").getAttribute("aria-sort")).toBe("descending");

    // The longest first: the step still running, for two hours by the clock of the engine; then
    // the one that failed after three attempts.
    await screen.getByRole("button", { name: "Trier par Durée" }).click();
    expect(header("Durée").getAttribute("aria-sort")).toBe("descending");
    expect(table.getByRole("row").nth(1).element().textContent).toMatch(/^notify/);
    expect(table.getByRole("row").nth(2).element().textContent).toMatch(/^label/);
  });
});

describe("a value of a step", () => {
  it("downloads as <run>-<key>-input.json, a key that holds a path, spaces or a # made safe", async () => {
    const key = "../orders/a b:c#1";
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        steps: [...run.steps, { ...run.steps[0]!, key }],
      }),
      getReadEnvironmentStepMockHandler({ ...step, key, input: { order: 1 } }),
    );
    const files: { name: string; type: string }[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      files.push({ name: "", type: (blob as Blob).type });
      return "blob:value";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      files.at(-1)!.name = this.download;
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const screen = await renderApp(`${page}?step=${encodeURIComponent(key)}`);
    await expect
      .poll(() => blockOf("Ce sur quoi elle a travaillé")?.querySelector(".cm-content"))
      .toBeTruthy();

    // A locator, found again as it is clicked: the block may be drawn again meanwhile, and a
    // button held from before would be gone (a click on it waits until the test times out).
    await screen.getByRole("button", { name: "Plus d'actions sur la valeur" }).first().click();
    await screen.getByRole("menuitem", { name: "Télécharger en JSON" }).click();

    expect(files).toEqual([
      { name: `${RUN.slice(0, 8)}-.._orders_a_b_c_1-input.json`, type: "application/json" },
    ]);
    expect(files[0]!.name).not.toMatch(/[/\\]/);
  });
});

describe("the preview of a value", () => {
  it("says how much of a value it leaves out, in bytes, never « 0 ko »", async () => {
    // 4,300 characters once in JSON, its quotes included: 300 left out.
    const screen = await render(<JsonPreview value={"x".repeat(4298)} />);

    await expect.element(screen.getByText("… 300 o de plus, sur la page du run.")).toBeVisible();
  });

  it("writes a value out once, not on each render of the list around it", async () => {
    let written = 0;
    const value = {
      toJSON: () => {
        written += 1;
        return { order_id: "o-1" };
      },
    };
    const screen = await render(<JsonPreview value={value} wrap />);
    await expect.element(screen.getByText(/order_id/)).toBeVisible();

    await screen.rerender(<JsonPreview value={value} wrap />);
    await screen.rerender(<JsonPreview value={value} />);

    expect(written).toBe(1);
  });

  it("folds an object or an array to what it holds, and unfolds it from its marker or its chip", async () => {
    const screen = await render(
      <JsonPreview value={{ order: { id: "o-1", lines: [1, 2, 3] }, paid: true }} wrap />,
    );
    const text = () => screen.container.querySelector("pre")!.textContent;
    const fold = screen.getByRole("button", { name: "Replier la ligne" });
    // The value, its order, the lines of its order.
    await expect.poll(() => fold.elements().length).toBe(3);
    expect(text()).toBe(
      JSON.stringify({ order: { id: "o-1", lines: [1, 2, 3] }, paid: true }, null, 2).replaceAll(
        "\n",
        "",
      ),
    );

    await fold.nth(2).click();
    expect(text()).toContain('"lines": [… 3 éléments]');
    expect(text()).not.toContain("1,");
    await fold.nth(1).click();
    expect(text()).toContain('"order": {… 2 clés},');
    expect(text()).toContain('"paid": true');
    expect(text()).not.toContain("o-1");

    await screen.getByRole("button", { name: "Replié : 2 clés" }).click();
    // Its lines folded still are.
    expect(text()).toContain('"id": "o-1"');
    expect(text()).toContain('"lines": [… 3 éléments]');
    await screen.getByRole("button", { name: "Déplier la ligne" }).click();
    expect(text()).toContain("3");
    await expect.element(screen.getByRole("button", { name: /^Replié/ })).not.toBeInTheDocument();
  });

  it("gives a value with nothing to fold no marker, at the edge of its block", async () => {
    const screen = await render(<JsonPreview value={{}} />);
    await expect.element(screen.getByText("{}")).toBeVisible();

    expect(screen.getByRole("button").elements()).toEqual([]);
    const pre = screen.container.querySelector("pre")!;
    const left = pre.getBoundingClientRect().left + parseFloat(getComputedStyle(pre).paddingLeft);
    expect(screen.getByText("{}").element().getBoundingClientRect().left).toBeCloseTo(left, 0);
  });

  it("counts the bytes of what it leaves out, not its characters", async () => {
    // 1,000 « é » of 2 bytes left out, and the closing quote: 2,001 bytes.
    const screen = await render(<JsonPreview value={"é".repeat(4999)} />);

    await expect.element(screen.getByText("… 2 ko de plus, sur la page du run.")).toBeVisible();
  });
});

describe("a run blocked for its absent version", () => {
  const blocked: AdminRun = { ...run, status: "blocked", finishedAt: null, error: null };
  const keptPath = "apps/api/src/orders/fulfill-order.v1.workflow.ts";
  const modulePath = "apps/api/src/orders/orders.module.ts";
  const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
  const OLD = "9".repeat(40);
  const code = `@Workflow({ slug: "fulfill-order", version: 1, trigger: { type: "event", event: "order.paid" } })
export class FulfillOrderWorkflowV1 {
  async run() {}
}
`;
  const moduleText = `import { Module } from "@nestjs/common";

import { FulfillOrderWorkflow } from "#src/orders/fulfill-order.workflow";

@Module({ providers: [FulfillOrderWorkflow] })
export class OrdersModule {}
`;
  /** The repository of the project, the code of version 1 `found` in a commit or in the branch. */
  const repositoryOf = (
    found: "commit" | "head" | "nowhere",
    saved: { path: string; content: string }[],
  ) => [
    http.get(runPath, () => HttpResponse.json(blocked)),
    http.get("*/projects/:projectId/repository", () => HttpResponse.json(localRepository)),
    http.get("*/projects/:projectId/repository/version-source", ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect(Object.fromEntries(query)).toEqual({
        branch: "main",
        slug: "fulfill-order",
        version: "1",
      });
      return found === "nowhere"
        ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
        : HttpResponse.json(
            found === "head"
              ? { branch: "main", inHead: true, path: keptPath, commit: HEAD, content: null }
              : { branch: "main", inHead: false, path: keptPath, commit: OLD, content: code },
          );
    }),
    http.get("*/projects/:projectId/repository/index", () =>
      HttpResponse.json({
        branch: "main",
        head: HEAD,
        truncated: false,
        problems: [],
        elements: [
          {
            kind: "workflow",
            path: "apps/api/src/orders/fulfill-order.workflow.ts",
            at: { from: 0, to: 1, line: 1, endLine: 1 },
            declaredAs: "FulfillOrderWorkflow",
            slug: "fulfill-order",
            version: 2,
            trigger: { type: "event", event: "order.paid" },
            emits: [],
            waits: [],
            modules: [modulePath],
          },
        ],
      }),
    ),
    http.get("*/projects/:projectId/repository/drafts", () =>
      HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
    ),
    http.get("*/projects/:projectId/repository/drafts/file", () =>
      HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 }),
    ),
    http.get("*/projects/:projectId/repository/file", () =>
      HttpResponse.json({
        branch: "main",
        path: modulePath,
        sha: "a".repeat(40),
        commit: HEAD,
        size: moduleText.length,
        encoding: "utf-8",
        content: moduleText,
      }),
    ),
    http.post("*/projects/:projectId/repository/format", async ({ request }) =>
      HttpResponse.json({ content: ((await request.json()) as { content: string }).content }),
    ),
    http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
      const body = (await request.json()) as { drafts: { path: string; content: string }[] };
      saved.push(...body.drafts);
      return HttpResponse.json({
        drafts: body.drafts.map((draft) => ({
          branch: "main",
          path: draft.path,
          content: draft.content,
          encoding: "utf-8",
          base: HEAD,
          baseSha: null,
          updatedAt: "2026-12-14T10:00:00.000Z",
        })),
      });
    }),
  ];

  it("says that Dev deploys the code restored by itself, once committed", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.slug === "local"
                ? { ...environment, name: "Dev", branch: "main", deployedByTool: true }
                : environment,
            ),
          },
        ],
      }),
      ...repositoryOf("commit", []),
    );
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: "Restaurer le code de la v1" }).click();

    await expect
      .element(screen.getByRole("status").filter({ hasText: "restauré" }))
      .toHaveTextContent(
        "Code de la version 1 restauré en brouillon dans fulfill-order.v1.workflow.ts, sur main. Commitez-le : Dev se redéploie tout seul, et le run repartira. Ouvrir dans l'éditeur",
      );
  });

  it("restores the code of its version from the commit that had it, as drafts (ADR 0022)", async () => {
    const saved: { path: string; content: string }[] = [];
    worker.use(...repositoryOf("commit", saved));
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: "Restaurer le code de la v1" }).click();

    await expect
      .element(screen.getByRole("status").filter({ hasText: "restauré" }))
      .toHaveTextContent(
        "Code de la version 1 restauré en brouillon dans fulfill-order.v1.workflow.ts, sur main. Commitez-le, puis déployez main sur Local : le run repartira. Ouvrir dans l'éditeur",
      );
    const written = new Map(saved.map((draft) => [draft.path, draft.content]));
    expect(written.get(keptPath)).toBe(code);
    expect(written.get(modulePath)).toContain(
      "providers: [FulfillOrderWorkflow, FulfillOrderWorkflowV1]",
    );
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir dans l'éditeur" }))
      .toHaveAttribute(
        "href",
        `/projects/boutique/editor?branch=main&path=${encodeURIComponent(keptPath)}`,
      );
  });

  it("says when the branch has the code already, or no commit does", async () => {
    const saved: { path: string; content: string }[] = [];
    worker.use(...repositoryOf("head", saved));
    const screen = await renderApp(page);
    await screen.getByRole("button", { name: "Restaurer le code de la v1" }).click();
    await expect
      .element(screen.getByRole("status").filter({ hasText: "déjà dans main" }))
      .toHaveTextContent(
        "La version 1 est déjà dans main (fulfill-order.v1.workflow.ts) : déployez main sur Local, et le run repartira. Ouvrir dans l'éditeur",
      );
    await screen.unmount();

    worker.use(...repositoryOf("nowhere", saved));
    const again = await renderApp(page);
    await again.getByRole("button", { name: "Restaurer le code de la v1" }).click();
    await expect
      .element(again.getByRole("alert").filter({ hasText: "Aucun commit" }))
      .toHaveTextContent(
        "Aucun commit de main ne garde la version 1 de fulfill-order : annulez le run.",
      );
    expect(saved).toEqual([]);
  });
});

describe("a run whose version is in no process any more, before it wakes", () => {
  // It said « abandonne dans 7 jours, et continue alors avec null », which it cannot (test of
  // 2026-12-15, K22).
  it("says it goes no further, and offers the code of its version (K22)", async () => {
    const waiting: AdminRun = { ...run, status: "waiting", finishedAt: null, error: null };
    worker.use(
      http.get(runPath, () => HttpResponse.json(waiting)),
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(localRepository)),
      getListEnvironmentWorkflowsMockHandler({
        ...workflows,
        workflows: workflows.workflows.map((workflow) =>
          workflow.slug === "fulfill-order"
            ? {
                ...workflow,
                versions: workflow.versions.map((version) =>
                  version.version === 1 ? { ...version, status: "retired" as const } : version,
                ),
              }
            : workflow,
        ),
      }),
    );
    const screen = await renderApp(page);
    await expect
      .element(
        screen.getByText(
          "Le code de la v1 n'est plus dans Local : ce run ne peut plus avancer. Il repart seul quand ce code y revient ; sinon, annulez-le.",
        ),
      )
      .toBeVisible();
    expect(document.body.textContent).not.toContain("continue alors avec null");
    await expect
      .element(screen.getByRole("button", { name: "Restaurer le code de la v1" }))
      .toBeVisible();
  });
});

describe("a run of an older version than its workflow's", () => {
  it("says it keeps the code it started with, and links how the versions work (ADR 0022)", async () => {
    const waiting: AdminRun = { ...run, status: "waiting", finishedAt: null, error: null };
    worker.use(
      http.get(runPath, () => HttpResponse.json(waiting)),
      getListEnvironmentWorkflowsMockHandler(workflows),
    );
    const screen = await renderApp(page);

    // fulfill-order is at version 2 in the database; this run started on version 1.
    const note = screen.getByText(/^v1 · ancienne version/);
    await expect
      .element(note)
      .toHaveTextContent(
        "v1 · ancienne version : ce run garde le code avec lequel il a démarré. La version courante est la v2. Comment marchent les versions",
      );
    await expect
      .element(screen.getByRole("link", { name: "Comment marchent les versions" }))
      .toHaveAttribute("href", "/help/versions");
  });

  it("says it kept it once finished, and nothing for a run of the current version", async () => {
    worker.use(getListEnvironmentWorkflowsMockHandler(workflows));
    const screen = await renderApp(page);
    await expect
      .poll(() => document.body.textContent)
      .toContain("v1 · ancienne version : ce run a gardé le code avec lequel il a démarré.");
    await screen.unmount();

    worker.use(http.get(runPath, () => HttpResponse.json({ ...run, version: 2 })));
    const current = await renderApp(page);
    await expect.poll(() => document.body.textContent).toContain("fulfill-order · v2");
    expect(current.getByText(/ancienne version/).elements()).toEqual([]);
  });
});
