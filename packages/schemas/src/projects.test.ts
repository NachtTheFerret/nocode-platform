import { describe, expect, it } from "vitest";

import { newEnvironmentSchema } from "./index";

const KEY = "a-key-of-the-admin-api-for-the-tests-only";
const ADDRESS = "Une adresse en http:// ou https://";

const environment = (url: string) => ({ name: "Local", url, key: KEY });

describe("the address of a new environment", () => {
  // What a user types in the form, and what reaches the API: a value no URL parser takes.
  it.each(["", "pas une adresse", "localhost 3000", "http://", "http://a b"])(
    "refuses %j as an address, without throwing",
    (url) => {
      const result = newEnvironmentSchema.safeParse(environment(url));

      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path: ["url"], message: ADDRESS }),
      ]);
    },
  );

  // The API pipe and the form read the schema through Standard Schema; the form takes no Promise.
  it.each(["", "pas une adresse", "http://"])(
    "answers %j through Standard Schema at once, with its issue",
    async (url) => {
      const result = newEnvironmentSchema["~standard"].validate(environment(url));

      await expect(Promise.resolve(result)).resolves.toEqual({
        issues: [expect.objectContaining({ path: ["url"], message: ADDRESS })],
      });
      expect(result).not.toBeInstanceOf(Promise);
    },
  );

  // Each rule after the parse still holds, with its message: what `abort` stops is the failed parse.
  it.each([
    ["an address that is no http", "ftp://host", ADDRESS],
    [
      "an address with credentials",
      "http://user:password@localhost:3000",
      "Sans identifiant ni mot de passe : l'outil s'annonce avec la clé",
    ],
    [
      "an address with a query",
      "http://localhost:3000/latest/meta-data?",
      "Sans ? ni # : l'adresse de l'API seulement",
    ],
    [
      "an address with a fragment",
      "http://169.254.169.254/latest/meta-data/#",
      "Sans ? ni # : l'adresse de l'API seulement",
    ],
    [
      "an address too long",
      `http://localhost:3000/${"a".repeat(2048)}`,
      "2 048 caractères au plus",
    ],
  ])("still refuses %s, with its own message", (_name, url, message) => {
    const result = newEnvironmentSchema.safeParse(environment(url));

    expect(result.error?.issues).toEqual([expect.objectContaining({ path: ["url"], message })]);
  });

  it("keeps an address as its origin and its path, normalized", () => {
    const result = newEnvironmentSchema.parse(
      environment("HTTP://localhost:3000/api/../admin/v1/"),
    );

    expect(result.url).toBe("http://localhost:3000");
  });
});
