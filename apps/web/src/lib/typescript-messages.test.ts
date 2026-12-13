// The common errors of TypeScript said in French, from the messages TypeScript 7 gives a wrong
// write of Drizzle, as a project made by the generator has them (test of 2026-12-13).
import { describe, expect, it } from "vitest";

import { frenchMessage } from "#src/lib/typescript-messages";

/** The type of the rows of a table `orders` (id, client, total) as TypeScript 7 writes it. */
const ROWS =
  "{ client: string | Placeholder<string, any> | SQL<unknown>; id?: string | Placeholder<string, any> | SQL<unknown> | undefined; total: number | Placeholder<string, any> | SQL<...>; }[]";

describe("the errors of TypeScript in French", () => {
  it("says what may be wrong with the values of an insert, and that the column underlined may be right", () => {
    // The same message for a value of another type, a column missing, a column unknown.
    const message = `No overload matches this call.\n  The last overload gave the following error.\n    Object literal may only specify known properties, and 'client' does not exist in type '${ROWS}'.`;
    expect(frenchMessage(message)).toBe(
      "Ces valeurs ne vont pas dans la table : une colonne obligatoire manque, une colonne n'existe pas, ou une valeur n'a pas le type de sa colonne. TypeScript souligne la première, client, qui n'est pas forcément en faute.",
    );
  });

  it("says a value of another type in words, without what Drizzle adds to a column's type", () => {
    expect(
      frenchMessage(
        "Type 'string' is not assignable to type 'number | PgColumn<any, PgColumnBaseConfig<any>, {}> | Placeholder<string, any> | SQL<unknown> | undefined'.",
      ),
    ).toBe("Un texte ne va pas où un nombre est attendu.");
    expect(frenchMessage("Type 'number' is not assignable to type 'Date'.")).toBe(
      "Un nombre ne va pas où une date est attendue.",
    );
    expect(frenchMessage("Type '\"douze\"' is not assignable to type 'number'.")).toBe(
      'Le texte "douze" ne va pas où un nombre est attendu.',
    );
    expect(
      frenchMessage("Argument of type 'number' is not assignable to parameter of type 'string'."),
    ).toBe("Un nombre ne va pas où un texte est attendu.");
    expect(frenchMessage("Type 'Order' is not assignable to type 'Invoice'.")).toBe(
      "Une valeur de type Order ne va pas où une valeur de type Invoice est attendue.",
    );
  });

  it("names a column the table does not have, and the one meant", () => {
    expect(
      frenchMessage(
        "Object literal may only specify known properties, but 'idtotal' does not exist in type '{ client?: string | PgColumn<...> | undefined; total?: number | ... 3 more ... | undefined; }'. Did you mean to write 'total'?",
      ),
    ).toBe("idtotal n'existe pas ici. Vouliez-vous écrire total ?");
  });

  it("says the other common errors", () => {
    expect(
      frenchMessage(
        "Property 'client' is missing in type '{ total: number; }' but required in type 'Row'.",
      ),
    ).toBe("Il manque client, obligatoire.");
    expect(frenchMessage("Cannot find name 'ordr'. Did you mean 'order'?")).toBe(
      "Le nom ordr n'existe pas ici. Vouliez-vous écrire order ?",
    );
    expect(frenchMessage("Property 'totl' does not exist on type 'Order'.")).toBe(
      "totl n'existe pas sur Order.",
    );
    expect(frenchMessage("Expected 1 arguments, but got 2.")).toBe("1 argument attendu, 2 donnés.");
    expect(frenchMessage("'list' is declared but its value is never read.")).toBe(
      "list n'est jamais lu.",
    );
    expect(frenchMessage("Parameter 'row' implicitly has an 'any' type.")).toBe(
      "Le paramètre row n'a pas de type.",
    );
    expect(frenchMessage("'order' is possibly 'undefined'.")).toBe("order peut être undefined.");
  });

  it("leaves an error it does not know as TypeScript says it", () => {
    expect(frenchMessage("'number' is deprecated.")).toBeUndefined();
  });
});
