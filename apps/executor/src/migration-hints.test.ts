import { describe, expect, it } from "vitest";

import {
  asNew,
  hintArguments,
  type MigrationHint,
  questionsOf,
  readEnvelope,
  refusedAnswer,
  stoppedForAnswers,
  unresolvedOf,
} from "#src/migration-hints";

// What drizzle-kit 1.0.0-rc.5 answered, with its input a pipe, to a schema whose table parcels
// became packages, and whose column shipments.shipper became carrier, note became memo.
const ASKED =
  '{"status":"missing_hints","unresolved":[' +
  '{"type":"rename_or_create","kind":"table","entity":["public","packages"]},' +
  '{"type":"rename_or_create","kind":"column","entity":["public","shipments","carrier"]},' +
  '{"type":"rename_or_create","kind":"column","entity":["public","shipments","memo"]}]}';

const column = (table: string, name: string, diff: "create" | "drop") => ({
  $diffType: diff,
  schema: "public",
  table,
  name,
  type: "text",
  notNull: true,
  entityType: "columns",
});

// The same, every new thing answered « new » (--explain): what it would drop.
const EXPLAINED = {
  status: "ok",
  dialect: "postgresql",
  statements: [
    {
      type: "create_table",
      table: { $diffType: "create", schema: "public", name: "packages", columns: [] },
    },
    {
      type: "drop_table",
      table: { $diffType: "drop", schema: "public", name: "parcels", columns: [] },
      key: '"public"."parcels"',
    },
    { type: "add_column", column: column("shipments", "carrier", "create"), isPK: false },
    { type: "add_column", column: column("shipments", "memo", "create"), isPK: false },
    { type: "drop_column", column: column("shipments", "shipper", "drop") },
    { type: "drop_column", column: column("shipments", "note", "drop") },
    { type: "drop_column", column: column("orders", "carrier_id", "drop") },
  ],
  hints: [],
};

describe("the questions of drizzle-kit", () => {
  it("reads what it asked, and for each new thing what of its kind it may be a rename of", () => {
    const output =
      "$ node --env-file-if-exists=.env node_modules/drizzle-kit/bin.cjs generate --output json\n" +
      `${ASKED}\n`;
    const unresolved = unresolvedOf(readEnvelope(output));
    expect(unresolved).toEqual([
      { kind: "table", entity: ["public", "packages"] },
      { kind: "column", entity: ["public", "shipments", "carrier"] },
      { kind: "column", entity: ["public", "shipments", "memo"] },
    ]);
    // A column is renamed in its own table only: orders.carrier_id is none of them.
    expect(questionsOf(unresolved!, readEnvelope(JSON.stringify(EXPLAINED)))).toEqual([
      { kind: "table", entity: ["public", "packages"], from: [["public", "parcels"]] },
      {
        kind: "column",
        entity: ["public", "shipments", "carrier"],
        from: [
          ["public", "shipments", "shipper"],
          ["public", "shipments", "note"],
        ],
      },
      {
        kind: "column",
        entity: ["public", "shipments", "memo"],
        from: [
          ["public", "shipments", "shipper"],
          ["public", "shipments", "note"],
        ],
      },
    ]);
    // The dry run that lists them answers each question « new ».
    expect(unresolved!.map(asNew)).toEqual([
      { type: "create", kind: "table", entity: ["public", "packages"] },
      { type: "create", kind: "column", entity: ["public", "shipments", "carrier"] },
      { type: "create", kind: "column", entity: ["public", "shipments", "memo"] },
    ]);
  });

  it("offers no rename for a kind other than a table or a column", () => {
    const unresolved = unresolvedOf(
      readEnvelope(
        '{"status":"missing_hints","unresolved":[{"type":"rename_or_create","kind":"index","entity":["public","shipments","by_carrier"]}]}',
      ),
    );
    expect(
      questionsOf(unresolved!, { status: "ok", statements: [{ type: "drop_index" }] }),
    ).toEqual([{ kind: "index", entity: ["public", "shipments", "by_carrier"], from: [] }]);
  });

  it("gives no question it could not take the answer to, nor when a run answered otherwise", () => {
    const asked = (item: Record<string, unknown>) =>
      readEnvelope(JSON.stringify({ status: "missing_hints", unresolved: [item] }));
    // A loss of data to confirm: drizzle-kit asks it of push, never of generate on Postgres.
    expect(
      unresolvedOf(
        asked({ type: "confirm_data_loss", kind: "table", entity: ["public", "x"], reason: "x" }),
      ),
    ).toBeUndefined();
    // A name an answer would not pass on, a kind it does not know.
    expect(
      unresolvedOf(asked({ type: "rename_or_create", kind: "column", entity: ["public", "a b"] })),
    ).toBeUndefined();
    expect(
      unresolvedOf(asked({ type: "rename_or_create", kind: "trigger", entity: ["public", "t"] })),
    ).toBeUndefined();
    // Another answer: written, failed, or no answer at all.
    expect(unresolvedOf(readEnvelope('{"status":"no_changes"}'))).toBeUndefined();
    expect(unresolvedOf(readEnvelope("Error: Cannot find module 'drizzle-kit'"))).toBeUndefined();
    expect(
      unresolvedOf(readEnvelope('{"status":"missing_hints","unresolved":[]}')),
    ).toBeUndefined();

    const unresolved = unresolvedOf(readEnvelope(ASKED))!;
    expect(
      questionsOf(unresolved, { status: "error", error: { code: "invalid_hints" } }),
    ).toBeUndefined();
    expect(questionsOf(unresolved, undefined)).toBeUndefined();
    // A thing gone whose name an answer would not take: none is offered rather than a wrong list.
    expect(
      questionsOf(unresolved, {
        status: "ok",
        statements: [{ type: "drop_column", column: column("shipments", "old name", "drop") }],
      }),
    ).toBeUndefined();
  });

  it("reads the last answer among the lines, past one it cannot read", () => {
    expect(readEnvelope('{"status": broken\n{"status":"no_changes"}\n')).toEqual({
      status: "no_changes",
    });
    expect(readEnvelope('packages/db db:generate: {"status":"ok","statements":[]}')).toEqual({
      status: "ok",
      statements: [],
    });
    expect(readEnvelope('{"status":"ok"}\n{"status": broken')).toEqual({ status: "ok" });
  });

  it("tells it stopped for answers by its report, whatever the code pnpm ends with", () => {
    expect(
      stoppedForAnswers(
        "+ carrier column will be created\nmissing_hints: 1 unresolved decisions\n\n" +
          "1. Rename or create  —  column  public.shipments.carrier\n" +
          "[ELIFECYCLE] Command failed with exit code 2.\nError: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL\n",
      ),
    ).toBe(true);
    expect(stoppedForAnswers("Error: Cannot find module 'drizzle-kit'\n")).toBe(false);
    expect(stoppedForAnswers('{"status":"missing_hints","unresolved":[]}')).toBe(false);
  });

  it("tells an answer it refused, a rename of what is not gone, from its other errors", () => {
    expect(
      refusedAnswer(
        "Reading config file 'drizzle.config.ts'\n" +
          'rename hint\'s `from` ["public","shipments","shipper"] doesn\'t match any deleted column\n',
      ),
    ).toBe(true);
    expect(refusedAnswer("missing_hints: 1 unresolved decisions\n")).toBe(false);
    expect(refusedAnswer("Error: Cannot find module 'drizzle-kit'\n")).toBe(false);
  });

  it("passes the answers as one argument, and none when there is none", () => {
    const hints: MigrationHint[] = [
      {
        type: "rename",
        kind: "column",
        from: ["public", "shipments", "shipper"],
        to: ["public", "shipments", "carrier"],
      },
    ];
    expect(hintArguments(hints)).toEqual(["--hints", JSON.stringify(hints)]);
    expect(hintArguments([])).toEqual([]);
    expect(hintArguments(undefined)).toEqual([]);
  });
});
