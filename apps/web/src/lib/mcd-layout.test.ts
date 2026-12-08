import { describe, expect, it } from "vitest";

import type { AdminTablesTablesItem } from "#src/api/generated/api.schemas";
import { BOX_WIDTH, diagramOf, HEADER_HEIGHT, ROW_HEIGHT } from "#src/lib/mcd-layout";

/** A table of `columns` uuid columns, `id` its key, pointing at `refs` by `<table>_id`. */
function table(
  name: string,
  columns: string[] = [],
  refs: string[] = [],
  primaryKey = ["id"],
): AdminTablesTablesItem {
  const all = ["id", ...columns, ...refs.map((ref) => `${ref}_id`)];
  return {
    name,
    columns: all.map((column) => ({
      name: column,
      type: "uuid",
      notNull: true,
      hasDefault: false,
      primaryKey: primaryKey.includes(column),
    })),
    primaryKey,
    foreignKeys: refs.map((ref) => ({
      columns: [`${ref}_id`],
      table: ref,
      foreignColumns: ["id"],
    })),
  };
}

const xOf = (diagram: ReturnType<typeof diagramOf>, name: string) =>
  diagram.tables.find((placed) => placed.table.name === name)?.x;

describe("the layout of the MCD", () => {
  it("puts a table pointed at left of those that point at it, by name in a column", () => {
    const diagram = diagramOf([
      table("orders", ["status"], ["products", "customers"]),
      table("products", ["name"]),
      table("customers"),
      table("lines", [], ["orders"]),
    ]);

    expect(xOf(diagram, "customers")).toBe(0);
    expect(xOf(diagram, "products")).toBe(0);
    expect(xOf(diagram, "orders")).toBeGreaterThan(0);
    expect(xOf(diagram, "lines")).toBeGreaterThan(xOf(diagram, "orders")!);
    // In the first column, by name, one under the other.
    const first = diagram.tables.filter((placed) => placed.x === 0);
    expect(first.map((placed) => placed.table.name)).toEqual(["customers", "products"]);
    expect(first[1]!.y).toBeGreaterThan(first[0]!.y + first[0]!.height);
    expect(first[0]!.height).toBe(HEADER_HEIGHT + ROW_HEIGHT);
    expect(diagram.width).toBe(xOf(diagram, "lines")! + BOX_WIDTH);
  });

  it("gives each relation its columns, one to many unless the key is the whole primary key", () => {
    const profiles = table("profiles", [], ["users"], ["users_id"]);
    const diagram = diagramOf([table("users"), profiles, table("posts", [], ["users"])]);

    expect(diagram.relations).toEqual([
      {
        from: "profiles",
        to: "users",
        columns: ["users_id"],
        foreignColumns: ["id"],
        one: true,
      },
      { from: "posts", to: "users", columns: ["users_id"], foreignColumns: ["id"], one: false },
    ]);
  });

  it("keeps a table that points at itself in its column, and ends with a cycle", () => {
    const tree = table("nodes", [], ["nodes"]);
    const a = table("a", [], ["b"]);
    const b = table("b", [], ["a"]);

    const diagram = diagramOf([tree, a, b]);

    expect(xOf(diagram, "nodes")).toBe(0);
    expect(diagram.relations.map((relation) => `${relation.from}>${relation.to}`)).toEqual([
      "nodes>nodes",
      "a>b",
      "b>a",
    ]);
    expect(diagram.tables).toHaveLength(3);
  });

  it("draws no line to a table the code does not declare", () => {
    const diagram = diagramOf([table("orders", [], ["payments"])]);

    expect(diagram.relations).toEqual([]);
    expect(xOf(diagram, "orders")).toBe(0);
  });

  it("is empty with no table", () => {
    expect(diagramOf([])).toEqual({ tables: [], relations: [], width: 0, height: 0 });
  });
});
