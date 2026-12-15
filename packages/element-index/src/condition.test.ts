import { describe, expect, it } from "vitest";

import { conditionInWords } from "./condition";

/** The sentence, its code between backquotes. */
const said = (condition: string) =>
  conditionInWords(condition)
    .map((piece) => (piece.code ? `\`${piece.text}\`` : piece.text))
    .join("");

describe("a condition in words", () => {
  it("says what is empty, its sides in either order", () => {
    expect(said("delivered === null")).toBe("`delivered` is empty");
    expect(said("null == delivered")).toBe("`delivered` is empty");
    expect(said("activated !== null")).toBe("`activated` is not empty");
    expect(said('input.order_id === ""')).toBe("`input.order_id` is empty");
    expect(said("orders.length === 0")).toBe("`orders` is empty");
    expect(said("orders.length > 0")).toBe("`orders` is not empty");
  });

  it("says a comparison in signs, as the conditions of a database step", () => {
    expect(said('order.status === "pending"')).toBe('`order.status` = `"pending"`');
    expect(said("order.total == LIMIT")).toBe("`order.total` = `LIMIT`");
    expect(said("charge.status !== 201")).toBe("`charge.status` ≠ `201`");
    expect(said("charge.status != 201")).toBe("`charge.status` ≠ `201`");
    expect(said("payment.score >= RISK_REVIEW")).toBe("`payment.score` ≥ `RISK_REVIEW`");
    expect(said("payment.score > RISK_REVIEW")).toBe("`payment.score` > `RISK_REVIEW`");
    expect(said("attempt <= TRIES")).toBe("`attempt` ≤ `TRIES`");
    expect(said("70 <= payment.score")).toBe("`70` ≤ `payment.score`");
    expect(said("null !== order.paid_at")).toBe("`order.paid_at` is not empty");
  });

  it("leaves a value alone as it is, and says what is true, false or not", () => {
    expect(said("payment.declined")).toBe("`payment.declined`");
    expect(said("decision?.approved === true")).toBe("`decision?.approved` is true");
    expect(said("decision?.approved === false")).toBe("`decision?.approved` is false");
    expect(said("!renewed")).toBe("not `renewed`");
    expect(said("!(a === b)")).toBe("not (`a` = `b`)");
  });

  it("says what a list contains, or does not", () => {
    expect(said('["paid", "review"].includes(order.status)')).toBe(
      '`["paid", "review"]` contains `order.status`',
    );
    expect(said('!input.tags.includes("vip")')).toBe('`input.tags` does not contain `"vip"`');
    expect(said("items.includes(a, 1)")).toBe("`items.includes(a, 1)`");
  });

  it("joins with and and or, in parentheses when they mix", () => {
    expect(said('order.status === "paid" || order.status === "review"')).toBe(
      '`order.status` = `"paid"` or `order.status` = `"review"`',
    );
    expect(said("orders.length === 0 && renewals.length === 0")).toBe(
      "`orders` is empty and `renewals` is empty",
    );
    expect(said("a && (b || !c)")).toBe("`a` and (`b` or not `c`)");
    expect(said("!(a && b)")).toBe("not (`a` and `b`)");
  });

  it("keeps a computation or a call as one piece of code, and a step by its key", () => {
    expect(said("attempt < TRIES - 1")).toBe("`attempt` < `TRIES - 1`");
    expect(said("total(order) > LIMIT * 2")).toBe("`total(order)` > `LIMIT * 2`");
    expect(said("isLate(order)")).toBe("`isLate(order)`");
    expect(said('await step("late", () => isLate(order))')).toBe("`late`");
    expect(said('!(await step("late", () => isLate(order)))')).toBe("not `late`");
  });

  it("leaves as code what has no words", () => {
    expect(said('typeof a === "string"')).toBe('`typeof a` = `"string"`');
    expect(said("a instanceof B")).toBe("`a instanceof B`");
    expect(said("a === ")).toBe("`a === `");
  });
});
