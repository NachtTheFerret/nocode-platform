import { describe, expect, it } from "vitest";

import { delimiterOf, parseCsv } from "#src/lib/csv";

describe("parseCsv (V3-fichier-ordinaire)", () => {
  it("reads the rows and their fields, the last line ended or not", () => {
    expect(parseCsv("id,name,stock\n1,Mug,30\n2,Carnet A5,120\n")).toEqual([
      ["id", "name", "stock"],
      ["1", "Mug", "30"],
      ["2", "Carnet A5", "120"],
    ]);
    expect(parseCsv("a,b\r\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("reads quoted fields: the delimiter, a line break and a doubled quote inside", () => {
    expect(parseCsv('name,note\n"Sweat, capuche","dit ""chaud""\nen hiver"\n')).toEqual([
      ["name", "note"],
      ["Sweat, capuche", 'dit "chaud"\nen hiver'],
    ]);
  });

  it("keeps empty fields, and skips the lines with nothing on them", () => {
    expect(parseCsv("a,b,c\n\n1,,3\n,,\n\n")).toEqual([
      ["a", "b", "c"],
      ["1", "", "3"],
      ["", "", ""],
    ]);
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv('""')).toEqual([[""]]);
  });

  it("takes the rest of the text in a quote left open", () => {
    expect(parseCsv('a,b\n1,"open\n2,3')).toEqual([
      ["a", "b"],
      ["1", "open\n2,3"],
    ]);
  });

  it("finds the delimiter in the first line: a comma, a semicolon or a tab", () => {
    expect(delimiterOf("id,name\n1,2")).toBe(",");
    expect(delimiterOf("id;nom;prix\n1;Mug;12,50")).toBe(";");
    expect(delimiterOf("id\tname\n1\tMug")).toBe("\t");
    expect(delimiterOf('"a;b",c\n')).toBe(",");
    expect(delimiterOf("seul\n")).toBe(",");
    expect(parseCsv("id;nom;prix\n1;Mug;12,50\n")).toEqual([
      ["id", "nom", "prix"],
      ["1", "Mug", "12,50"],
    ]);
  });
});
