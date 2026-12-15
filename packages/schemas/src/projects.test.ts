import { describe, expect, it } from "vitest";

import {
  adminKeySchema,
  createProjectSchema,
  FIXED_ENVIRONMENTS,
  freeSlug,
  saveEnvironmentSchema,
  saveViewSchema,
  SLUG_MAX,
  SLUG_PATTERN,
  slugOf,
} from "./index";

const KEY = "a-key-of-the-admin-api-for-the-tests-only";
const ADDRESS = "An address in http:// or https://";

const APP = "0198f0b2-0000-7000-8000-000000000006";
/** An environment that deploys one API at `url`. */
const environment = (url: string) => ({
  name: "Local",
  key: KEY,
  deployments: [{ application: APP, deployed: true, url }],
});
const URL_PATH = ["deployments", 0, "url"];

describe("the address of an application in an environment", () => {
  // What a user types in the form, and what reaches the API: a value no URL parser takes.
  it.each(["", "pas une adresse", "localhost 3000", "http://", "http://a b"])(
    "refuses %j as an address, without throwing",
    (url) => {
      const result = saveEnvironmentSchema.safeParse(environment(url));

      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path: URL_PATH, message: ADDRESS }),
      ]);
    },
  );

  // The API pipe and the form read the schema through Standard Schema; the form takes no Promise.
  it.each(["", "pas une adresse", "http://"])(
    "answers %j through Standard Schema at once, with its issue",
    async (url) => {
      const result = saveEnvironmentSchema["~standard"].validate(environment(url));

      await expect(Promise.resolve(result)).resolves.toEqual({
        issues: [expect.objectContaining({ path: URL_PATH, message: ADDRESS })],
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
      "Without a username or a password: the tool identifies itself with the key",
    ],
    [
      "an address with a query",
      "http://localhost:3000/latest/meta-data?",
      "Without ? or #: only the address of the API",
    ],
    [
      "an address with a fragment",
      "http://169.254.169.254/latest/meta-data/#",
      "Without ? or #: only the address of the API",
    ],
    [
      "an address too long",
      `http://localhost:3000/${"a".repeat(2048)}`,
      "2 048 characters at most",
    ],
  ])("still refuses %s, with its own message", (_name, url, message) => {
    const result = saveEnvironmentSchema.safeParse(environment(url));

    expect(result.error?.issues).toEqual([expect.objectContaining({ path: URL_PATH, message })]);
  });

  it("keeps an address as its origin and its path, normalized", () => {
    const result = saveEnvironmentSchema.parse(
      environment("HTTP://localhost:3000/api/../admin/v1/"),
    );

    expect(result.deployments[0]).toMatchObject({ url: "http://localhost:3000" });
  });
});

describe("the identifier a name gives", () => {
  it.each([
    ["Boutique", "boutique"],
    ["Café", "cafe"],
    ["Pré-prod", "pre-prod"],
    ["Pre prod", "pre-prod"],
    ["  Mon   projet !  ", "mon-projet"],
    ["Cœur & Æther", "coeur-aether"],
    ["Straße", "strasse"],
    ["ÉLISE", "elise"],
    ["2026", "projet-2026"],
    ["!!!", "projet"],
    ["", "projet"],
    ["日本", "projet"],
  ])("gives %j the identifier %j", (name, slug) => {
    expect(slugOf(name, "projet")).toBe(slug);
  });

  it("stays within 50 characters, with no dash at either end", () => {
    const long = slugOf(`${"a".repeat(49)} b`, "projet");
    const digits = slugOf("1".repeat(100), "projet");

    expect(long).toBe("a".repeat(49));
    expect(digits).toBe(`projet-${"1".repeat(43)}`);
    for (const slug of [long, digits, slugOf("é".repeat(100), "projet")]) {
      expect(slug.length).toBeLessThanOrEqual(SLUG_MAX);
      expect(slug).toMatch(SLUG_PATTERN);
    }
  });

  it("numbers an identifier two names share, the reserved one too, within 50 characters", () => {
    const taken = new Set(["cafe", "cafe-2", "a".repeat(50)]);

    expect(freeSlug("boutique", taken)).toBe("boutique");
    expect(freeSlug("cafe", taken)).toBe("cafe-3");
    expect(freeSlug("new", taken)).toBe("new-2");
    expect(freeSlug("a".repeat(50), taken)).toBe(`${"a".repeat(48)}-2`);
    // A cut that ends on a dash keeps one dash only.
    expect(freeSlug(`${"a".repeat(47)}-bb`, new Set([`${"a".repeat(47)}-bb`]))).toBe(
      `${"a".repeat(47)}-2`,
    );
  });
});

describe("the body of an environment", () => {
  it("takes an application once, keeps its address normalized, and a key may be left out", () => {
    // One key for the environment (ADR 0022): one beside an address is no part of it.
    const beside = saveEnvironmentSchema.parse({
      name: "Staging",
      key: ` ${KEY} `,
      deployments: [{ application: APP, deployed: true, url: "http://localhost:3000", key: KEY }],
    });
    expect(beside).toEqual({
      name: "Staging",
      key: KEY,
      deployments: [{ application: APP, deployed: true, url: "http://localhost:3000" }],
    });

    const twice = saveEnvironmentSchema.safeParse({
      name: "Local",
      deployments: [
        { application: APP, deployed: false },
        { application: APP, deployed: false },
      ],
    });
    const kept = saveEnvironmentSchema.parse({
      name: "Local",
      deployments: [{ application: APP, deployed: true, url: "HTTP://localhost:3000/admin/v1/" }],
    });

    expect(twice.success).toBe(false);
    expect(kept).toEqual({
      name: "Local",
      deployments: [{ application: APP, deployed: true, url: "http://localhost:3000" }],
    });
  });
});

describe("the body of a new project", () => {
  it("refuses two applications of one identifier or one name, and more than 12", () => {
    const app = (slug: string, name = slug) => ({ slug, name, type: "api" });

    expect(
      createProjectSchema.safeParse({ name: "B", applications: [app("a"), app("a", "b")] }).success,
    ).toBe(false);
    expect(
      createProjectSchema.safeParse({ name: "B", applications: [app("a"), app("b", "a")] }).success,
    ).toBe(false);
    expect(
      createProjectSchema.safeParse({
        name: "B",
        applications: Array.from({ length: 13 }, (_, index) => app(`a${index}`)),
      }).success,
    ).toBe(false);
    expect(createProjectSchema.safeParse({ name: "B" }).success).toBe(true);
  });

  it("refuses an identifier a page takes, or one that is not one", () => {
    for (const slug of ["new", "Shop", "-shop", "shop-", "2026", "a".repeat(51)]) {
      expect(createProjectSchema.safeParse({ name: "B", slug }).success, slug).toBe(false);
    }
    expect(createProjectSchema.parse({ name: "B", slug: " shop " }).slug).toBe("shop");
  });
});

describe("the four environments of a project", () => {
  // ADR 0020: one Local, read by the browser, and one Dev, deployed by the tool, apart; their
  // identifiers are in the addresses of the console.
  it("are Local, Dev, Staging and Production, one of each kind, with identifiers a page takes not", () => {
    expect(FIXED_ENVIRONMENTS.map((environment) => environment.name)).toEqual([
      "Local",
      "Dev",
      "Staging",
      "Production",
    ]);
    expect(FIXED_ENVIRONMENTS.filter((environment) => environment.readByBrowser)).toHaveLength(1);
    expect(FIXED_ENVIRONMENTS.filter((environment) => environment.deployedByTool)).toHaveLength(1);
    expect(
      FIXED_ENVIRONMENTS.some(
        (environment) => environment.readByBrowser && environment.deployedByTool,
      ),
    ).toBe(false);
    for (const { slug } of FIXED_ENVIRONMENTS) {
      expect(slug).toMatch(SLUG_PATTERN);
      expect(freeSlug(slug, new Set())).toBe(slug);
    }
  });
});

describe("the body that changes a view", () => {
  it("takes a name, conditions or both, and refuses one with neither", () => {
    expect(saveViewSchema.safeParse({ name: "Échecs" }).success).toBe(true);
    expect(saveViewSchema.safeParse({ query: { status: "failed" } }).success).toBe(true);
    expect(saveViewSchema.safeParse({}).error?.issues).toEqual([
      expect.objectContaining({ message: "Give the view a name or conditions" }),
    ]);
  });
});

describe("the key of an admin API", () => {
  it("takes the key of a .env, trimmed, and refuses a short one or one with a space", () => {
    expect(adminKeySchema.parse(`  ${KEY}\n`)).toBe(KEY);
    expect(adminKeySchema.safeParse("trop courte").success).toBe(false);
    expect(adminKeySchema.safeParse(`${KEY} ${KEY}`).success).toBe(false);
    expect(adminKeySchema.safeParse("é".repeat(40)).success).toBe(false);
  });
});
