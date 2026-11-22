import { describe, expect, it } from "vitest";

import { conditionInWords } from "./condition";

/** The sentence, its code between backquotes. */
const said = (condition: string) =>
  conditionInWords(condition)
    .map((piece) => (piece.code ? `\`${piece.text}\`` : piece.text))
    .join("");

describe("a condition in words", () => {
  it("says what is empty, its sides in either order", () => {
    expect(said("delivered === null")).toBe("`delivered` est vide");
    expect(said("null == delivered")).toBe("`delivered` est vide");
    expect(said("activated !== null")).toBe("`activated` n'est pas vide");
    expect(said('input.order_id === ""')).toBe("`input.order_id` est vide");
    expect(said("orders.length === 0")).toBe("`orders` est vide");
    expect(said("orders.length > 0")).toBe("`orders` n'est pas vide");
  });

  it("says a value, a comparison and what is true or false", () => {
    expect(said('order.status === "pending"')).toBe('`order.status` vaut `"pending"`');
    expect(said("charge.status !== 201")).toBe("`charge.status` ne vaut pas `201`");
    expect(said("payment.score >= RISK_REVIEW")).toBe("`payment.score` est au moins `RISK_REVIEW`");
    expect(said("attempt < TRIES - 1")).toBe("`attempt` est plus petit que `TRIES - 1`");
    expect(said("payment.declined")).toBe("`payment.declined` est vrai");
    expect(said("decision?.approved === false")).toBe("`decision?.approved` est faux");
    expect(said("!renewed")).toBe("`renewed` est faux ou vide");
  });

  it("joins with et and ou, in parentheses when they mix", () => {
    expect(said('order.status === "paid" || order.status === "review"')).toBe(
      '`order.status` vaut `"paid"` ou `order.status` vaut `"review"`',
    );
    expect(said("orders.length === 0 && renewals.length === 0")).toBe(
      "`orders` est vide et `renewals` est vide",
    );
    expect(said("a && (b || !c)")).toBe("`a` est vrai et (`b` est vrai ou `c` est faux ou vide)");
    expect(said("!(a === b)")).toBe("non (`a` vaut `b`)");
  });

  it("names a step by its key, and leaves as code what has no words", () => {
    expect(said('await ctx.step("late", () => isLate(order))')).toBe("`late` est vrai");
    expect(said('typeof a === "string"')).toBe('`typeof a` vaut `"string"`');
    expect(said("a instanceof B")).toBe("`a instanceof B`");
    expect(said("a === ")).toBe("`a === `");
  });
});
