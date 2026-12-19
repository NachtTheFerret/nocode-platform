import { describe, expect, it } from "vitest";

import { composeRenames } from "#src/projects/column-renames";

const rename = (from: string, to: string, table = "products") => ({ table, from, to });

describe("composeRenames", () => {
  it("makes one rename of two that follow each other", () => {
    expect(composeRenames([rename("a", "b")], [rename("b", "c")])).toEqual([rename("a", "c")]);
    expect(composeRenames([], [rename("a", "b"), rename("b", "c")])).toEqual([rename("a", "c")]);
  });

  it("keeps none of a column that has its name again", () => {
    expect(composeRenames([rename("a", "b"), rename("x", "y")], [rename("b", "a")])).toEqual([
      rename("x", "y"),
    ]);
  });

  it("keeps apart the columns of two tables", () => {
    const orders = rename("b", "c", "orders");
    expect(composeRenames([rename("a", "b")], [orders])).toEqual([rename("a", "b"), orders]);
  });
});
