import type { savedViewQuerySchema } from "@repo/schemas";
import { describe, expect, expectTypeOf, it, onTestFinished } from "vitest";
import type { z } from "zod";

import { showLanguage } from "#src/i18n/i18n";
import { DEFAULT_LANGUAGE } from "#src/i18n/languages";
import {
  apiParams,
  durationBounds,
  instantOf,
  needsRevision3,
  parseQuery,
  queryText,
  type RunQuery,
} from "#src/lib/run-query";
import { parseWorkflowQuery } from "#src/lib/workflow-query";

// A view keeps the query of the page as it is: a condition the page reads that a view cannot keep
// fails the type check.
expectTypeOf<RunQuery>().toExtend<z.output<typeof savedViewQuerySchema>>();

const NOW = Date.parse("2026-11-12T12:00:00.000Z");

describe("the query of the runs, in words", () => {
  it("reads each condition by its French key, its English name too, and the words of the input", () => {
    expect(
      parseQuery(
        'statut:échoué,en-cours workflow:ship-order,pay-order version:2 depuis:24h avant:2026-11-10 durée:>5s étape:label erreur:"time out" tri:long dupont 42',
      ),
    ).toEqual({
      query: {
        status: "failed,running",
        workflow: "ship-order,pay-order",
        version: 2,
        since: "24h",
        before: "2026-11-10",
        duration: ">5s",
        step: "label",
        error: "time out",
        sort: "longest",
        q: "dupont 42",
      },
      problems: [],
    });
    expect(parseQuery("status:failed since:7d sort:oldest").query).toEqual({
      status: "failed",
      since: "7d",
      sort: "oldest",
    });
    // Without its accents, as typed in a hurry.
    expect(parseQuery("statut:echoue duree:<1m etape:x").query).toEqual({
      status: "failed",
      duration: "<1m",
      step: "x",
    });
  });

  it("says what it cannot read, and keeps the rest", () => {
    const { query, problems } = parseQuery(
      "statut:perdu couleur:rouge version:0 depuis:hier durée:vite tri:alpha ok",
    );

    expect(query).toEqual({ q: "ok" });
    expect(problems).toHaveLength(6);
    expect(problems[0]).toMatch(/^« perdu » : des statuts parmi en-file, en-cours/);
    expect(problems[1]).toMatch(/^« couleur » n'est pas un filtre/);
  });

  it("reads no key, status or order from the names every object has", () => {
    expect(parseQuery("constructor:x")).toEqual({
      query: {},
      problems: [expect.stringMatching(/^« constructor » n'est pas un filtre/)],
    });
    expect(parseQuery("statut:constructor tri:constructor").problems).toHaveLength(2);
    // A view keeps the statuses it was given: one that is none is written as it is.
    expect(queryText({ status: "failed,constructor" })).toBe("statut:échoué,constructor");
  });

  it("writes a query back in the words it reads, the default order left out", () => {
    const text =
      'statut:échoué,en-cours workflow:ship-order version:2 depuis:24h durée:2s..10s erreur:"time out" tri:court dupont';

    expect(queryText(parseQuery(text).query)).toBe(text);
    expect(queryText(parseQuery("tri:récent").query)).toBe("");
  });

  it("reads a duration, a span and a day", () => {
    expect(durationBounds(">5s")).toEqual({ min: 5000 });
    expect(durationBounds("<=1,5m")).toEqual({ max: 90_000 });
    expect(durationBounds("200ms..2s")).toEqual({ min: 200, max: 2000 });
    expect(durationBounds("10s..2s")).toBeUndefined();
    expect(instantOf("24h", NOW)).toBe("2026-11-11T12:00:00.000Z");
    expect(instantOf("30m", NOW)).toBe("2026-11-12T11:30:00.000Z");
    expect(instantOf("7j", NOW)).toBe("2026-11-05T12:00:00.000Z");
    expect(instantOf("demain", NOW)).toBeUndefined();
  });

  it("gives the API its parameters, a span read now, an order as a sort", () => {
    expect(
      apiParams(
        { status: "failed", since: "24h", duration: "1s..5s", q: "dupont", sort: "shortest" },
        NOW,
      ),
    ).toEqual({
      workflow: undefined,
      status: "failed",
      version: undefined,
      from: "2026-11-11T12:00:00.000Z",
      to: undefined,
      minDuration: "1000",
      maxDuration: "5000",
      step: undefined,
      error: undefined,
      input: "dupont",
      sort: "duration",
      order: "asc",
    });
  });

  it("knows what only revision 3 reads", () => {
    expect(needsRevision3({ status: "failed", workflow: "a" })).toBe(false);
    expect(needsRevision3({ status: "failed,running" })).toBe(true);
    expect(needsRevision3({ since: "24h" })).toBe(true);
    // As the API is asked: the default order, and a span it cannot read, ask nothing.
    expect(needsRevision3({ sort: "recent" })).toBe(false);
    expect(needsRevision3({ since: "hier" })).toBe(false);
  });
});

describe("the words of the bar in another language", () => {
  const french = "statut:échoué,en-file depuis:7j tri:ancien";
  const english = "status:failed,queued since:7d sort:oldest";

  it("are read in every language, and written in the one shown", async () => {
    onTestFinished(() => showLanguage(DEFAULT_LANGUAGE));
    for (const [language, written] of [
      ["en", english],
      ["fr", french],
    ] as const) {
      await showLanguage(language);
      for (const typed of [french, english]) {
        const { query, problems } = parseQuery(typed);
        expect(problems).toEqual([]);
        expect(query).toMatchObject({ status: "failed,pending", sort: "oldest" });
        expect(queryText(query)).toBe(written);
      }
      for (const typed of ["état:en-retard", "state:late"]) {
        expect(parseWorkflowQuery(typed)).toEqual({ query: { show: "late" }, problems: [] });
      }
    }
  });

  it("say what they could not read in the language shown", async () => {
    onTestFinished(() => showLanguage(DEFAULT_LANGUAGE));
    await showLanguage("en");
    expect(parseQuery("version:two").problems).toEqual([
      "“two” is not a version: a number, 1 or more.",
    ]);
  });
});
