import { describe, expect, it } from "vitest";

import { applyChanges } from "./edit";
import { keyBefore, keyChanges, readElsewhere, readerChange } from "./renamed-readers";

// The places that read a name renamed elsewhere (gardening test of 2026-12-15, L3 and L12).

const FILE = "apps/api/src/sale.ts";

/** The text with its place between « and », and that place. */
function marked(text: string) {
  const from = text.indexOf("«");
  return { text: text.replace(/[«»]/g, ""), place: { from, to: text.indexOf("»") - 1 } };
}

const renamed = (source: string, path = FILE) => {
  const { text, place } = marked(source);
  const change = readerChange(path, text, place, "stock", "quantity");
  return change && applyChanges(text, [change]);
};

describe("readerChange", () => {
  it("renames what reads the name: a property, a key, a string that names it", () => {
    expect(renamed("if (total > item.«stock») stop();")).toBe("if (total > item.quantity) stop();");
    expect(renamed("set({ «stock»: 1 });")).toBe("set({ quantity: 1 });");
    expect(renamed('item[«"stock"»];')).toBe('item["quantity"];');
    expect(renamed("const { «stock»: left } = item;")).toBe("const { quantity: left } = item;");
    expect(renamed("<p>{item.«stock»}</p>;", "apps/web/src/a.tsx")).toBe("<p>{item.quantity}</p>;");
  });

  it("keeps the variable of a short key, written or taken apart", () => {
    expect(renamed("set({ «stock» });")).toBe("set({ quantity: stock });");
    expect(renamed("const { «stock» } = item;")).toBe("const { quantity: stock } = item;");
    expect(renamed("const { «stock» = 0 } = item;")).toBe("const { quantity: stock = 0 } = item;");
    expect(renamed("<A b={{ «stock» }} />;", "a.tsx")).toBe("<A b={{ quantity: stock }} />;");
  });

  it("changes nothing at a place that is not that name alone", () => {
    expect(renamed("set({ «price»: stock });")).toBeUndefined();
    expect(renamed("check(«item.stock»);")).toBeUndefined();
  });
});

describe("keyChanges", () => {
  const keys = (source: string) => {
    const { text, place } = marked(source);
    return applyChanges(text, keyChanges(FILE, text, place, "stock", "quantity"));
  };

  it("renames the keys given to the call refused, wherever TypeScript says it", () => {
    expect(keys("db.values({ «id», stock: 1 });")).toBe("db.values({ id, quantity: 1 });");
    expect(keys("db.values(«[{ id, stock }, { stock: 2 }]»);")).toBe(
      "db.values([{ id, quantity: stock }, { quantity: 2 }]);",
    );
    expect(keys("db.«values»({ stock: 1 });")).toBe("db.values({ quantity: 1 });");
  });

  it("leaves the keys of another call, and what is in no call", () => {
    expect(keys("f({ stock: 1 }); g({ «id» });")).toBe("f({ stock: 1 }); g({ id });");
    expect(keys("const a = { «id», stock: 1 };")).toBe("const a = { id, stock: 1 };");
  });
});

describe("readElsewhere", () => {
  const elsewhere = (source: string) => {
    const from = source.indexOf("«");
    return readElsewhere(FILE, source.replace("«", ""), from);
  };

  it("takes a key of an object and what the file exports, not a name of its own", () => {
    expect(elsewhere("export const t = table('t', { «stock: int() });")).toBe(true);
    expect(elsewhere("export const «stockTable = 1;")).toBe(true);
    expect(elsewhere("export function «stockOf() {}")).toBe(true);
    expect(elsewhere("const «stock = 1;")).toBe(false);
    expect(elsewhere("export function f() { const «stock = 1; return stock; }")).toBe(false);
    expect(elsewhere("export function f(«stock: number) { return stock; }")).toBe(false);
  });
});

describe("keyBefore", () => {
  it("gives the key of a value and where its name starts, quoted or not", () => {
    const text = `z.object({ mode: z.string(), "kind" : z.int(), [x]: z.int() })`;
    expect(keyBefore(text, text.indexOf("z.string"))).toEqual({ name: "mode", from: 11 });
    expect(keyBefore(text, text.indexOf("z.int"))).toEqual({ name: "kind", from: 30 });
    expect(keyBefore(text, text.lastIndexOf("z.int"))).toBeUndefined();
  });
});
