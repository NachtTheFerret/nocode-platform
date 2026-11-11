// The styles of the app: the rows of the timeline are as tall as they say (2rem).
import "./styles.css";
import { delay, HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { render } from "vitest-browser-react";
import { page as browser, userEvent } from "vitest/browser";

import {
  getCheckEnvironmentMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentStepMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminRun } from "#src/api/generated/api.schemas";
import { JsonPreview } from "#src/components/json-preview";
import { axisOf } from "#src/components/run-timeline";
import { applyPreferences, getPreferences } from "#src/lib/preferences";
import { LOCAL, project, PROJECT, RUN, run, step, up } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(up),
  getReadEnvironmentRunMockHandler(run),
  getReadEnvironmentStepMockHandler(step),
);

const page = `/projects/${PROJECT}/environments/${LOCAL}/runs/${RUN}`;
const runPath = "*/projects/:projectId/environments/:environmentId/runs/:runId";
const stepPath = `${runPath}/steps/:key`;
const iso = (time: number) => new Date(time).toISOString();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
    await screen.getByRole("button", { name: /Compensation 1/ }).click();
    await expect.poll(() => timeline.getByRole("row").elements().length).toBe(2);
    // The chip clicked stays under the pointer: the chips keep their order.
    await expect.element(chips.first()).toMatchTextContent(/Étape/);
    await expect.element(chips.nth(1)).toHaveAttribute("aria-pressed", "true");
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
    const screen = await renderApp(`${page}?step=reserve`);

    await expect.element(screen.getByText("Ce sur quoi elle a travaillé")).toBeVisible();
    await expect.element(screen.getByText("Ce qu'elle a rendu"), { timeout: 6000 }).toBeVisible();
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
    const screen = await renderApp(page);
    const values = screen.getByRole("region", { name: "Valeurs du run" });
    await values.getByRole("button", { name: "Réponse brute de l'API" }).click();
    await expect.poll(() => values.element().querySelector(".cm-editor")).toBeTruthy();
    const folds = () => values.element().querySelectorAll(".cm-foldPlaceholder").length;

    await values.getByRole("button", { name: "Tout replier" }).click();
    await expect.poll(folds).toBeGreaterThan(0);
    const before = reads;
    await expect.poll(() => reads, { timeout: 5000 }).toBeGreaterThan(before);
    await pause(300);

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
    const screen = await renderApp(page);

    await expect.element(screen.getByText(/En cours par worker-9/)).toBeVisible();
    await expect
      .element(screen.getByText("Terminé", { exact: true }).first(), { timeout: 5000 })
      .toBeVisible();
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
            { statusCode: 502, problem: "unreachable", message: "did not answer" },
            { status: 502 },
          );
        }
        return HttpResponse.json({ ...run, status: "completed", error: null });
      }),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByText("En cours", { exact: true }).first()).toBeVisible();

    const notice = screen.getByText(/Le run n'a pas pu être relu/);
    await expect.element(notice, { timeout: 5000 }).toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: /fulfill-order/, level: 1 }))
      .toBeVisible();
    await expect
      .element(screen.getByText("Terminé", { exact: true }).first(), { timeout: 5000 })
      .toBeVisible();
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
    const screen = await renderApp(page);
    const heading = screen.getByRole("heading", { name: "Run introuvable" });

    await expect.element(heading, { timeout: 1500 }).toBeVisible();
    const read = calls;
    await pause(2500);

    expect(calls).toBe(read);
    await expect.element(heading).toBeVisible();
  });

  it("says a link whose run id is not one, without blaming the environment", async () => {
    worker.use(
      http.get(runPath, () =>
        HttpResponse.json({ statusCode: 400, message: "runId: Invalid UUID" }, { status: 400 }),
      ),
    );
    const screen = await renderApp(`/projects/${PROJECT}/environments/${LOCAL}/runs/0198f0b2`);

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
          { statusCode: 502, problem: "unreachable", message: "did not answer" },
          { status: 502 },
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
describe("the preview of a value", () => {
  it("says how much of a value it leaves out, in bytes, never « 0 ko »", async () => {
    // 4,300 characters once in JSON, its quotes included: 300 left out.
    const screen = await render(<JsonPreview value={"x".repeat(4298)} />);

    await expect.element(screen.getByText("… 300 o de plus, sur la page du run.")).toBeVisible();
  });

  it("counts the bytes of what it leaves out, not its characters", async () => {
    // 1,000 « é » of 2 bytes left out, and the closing quote: 2,001 bytes.
    const screen = await render(<JsonPreview value={"é".repeat(4999)} />);

    await expect.element(screen.getByText("… 2 ko de plus, sur la page du run.")).toBeVisible();
  });
});
