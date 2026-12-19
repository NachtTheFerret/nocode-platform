import type { AdminLogs, AdminMeta } from "@repo/schemas";
import { describe, expect, it } from "vitest";

import { checkAdminContract, type ContractAnswer } from "./contract";

/** An API of another kind that serves its meta and its log only, as revision 20 lets it. */
const meta: AdminMeta = {
  api: "admin",
  version: 1,
  revision: 20,
  features: ["meta", "meta.app", "logs", "explicit"],
  limits: { runs: 100, steps: 2000 },
  now: "2026-12-19T10:00:00.000Z",
  app: { id: "python" },
};
const logs: AdminLogs = {
  instance: { id: "instance" },
  lines: [
    {
      seq: 1,
      time: "2026-12-19T10:00:00.000Z",
      level: "info",
      message: "Application startup complete.",
      traceId: null,
      runId: null,
      text: '{"level":30,"msg":"Application startup complete."}',
      truncated: false,
    },
  ],
  first: 1,
  last: 1,
  limits: { lines: 2000, bytes: 1_048_576, line: 8192 },
};

/** An app answering `answers` by path, a 404 elsewhere, and what it was asked. */
function app(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const get = async (path: string): Promise<ContractAnswer> => {
    asked.push(path);
    const answer = answers[path];
    if (answer === undefined) return { status: 404, body: { statusCode: 404 } };
    return typeof answer === "object" && answer !== null && "status" in answer
      ? (answer as ContractAnswer)
      : { status: 200, body: answer };
  };
  return { asked, get };
}

describe("checkAdminContract", () => {
  it("finds nothing wrong with an app that answers each feature it lists, and asks no other", async () => {
    const { asked, get } = app({ meta, logs });
    expect(await checkAdminContract(get)).toEqual([]);
    expect(asked).toEqual(["meta", "logs"]);
  });

  it("says a route of a feature listed that does not answer, or not as its schema reads", async () => {
    const { get } = app({
      meta: { ...meta, features: [...meta.features, "metrics", "app"] },
      logs: { ...logs, last: "one" },
      app: { status: 500, body: {} },
    });
    expect(await checkAdminContract(get)).toEqual([
      { path: "app", problem: "It answered 500, not 200" },
      { path: "metrics", problem: "It answered 404, not 200" },
      { path: "logs", problem: expect.stringMatching(/^The answer does not read: last: /) },
    ]);
  });

  it("stops at a meta that does not read, or that does not list its features", async () => {
    expect(await checkAdminContract(app({ meta: { ...meta, api: "other" } }).get)).toEqual([
      { path: "meta", problem: expect.stringMatching(/^The answer does not read: api: /) },
    ]);
    expect(await checkAdminContract(app({}).get)).toEqual([
      { path: "meta", problem: "It answered 404, not 200" },
    ]);
    const implicit = app({ meta: { ...meta, features: ["meta", "logs"] } });
    expect(await checkAdminContract(implicit.get)).toEqual([
      {
        path: "meta",
        problem: "Its features do not list explicit: the contract is played from revision 20",
      },
    ]);
    expect(implicit.asked).toEqual(["meta"]);
  });
});
