import { ADMIN_KEY, WRONG_KEY } from "#fixtures/data";
import { ADMIN_ORIGIN } from "#fixtures/servers";

// What the global setup registers in the platform, through its API, before the tests: projects,
// and in their environments the address of their API, each pointed at a mode of the fake admin
// API, so that the console shows every state an environment can be in. A project comes with its
// four environments (ADR 0020): Local, read by the browser, and Dev, deployed by the tool, have
// none here; Staging and Production, which the tool reads, take what the tests need.

/** The two environments of a project that the tool reads, by their address and their key. */
export type Slot = "staging" | "production";

/** The state the platform must read of each environment; the global setup checks it. */
type ExpectedState = "up" | "refused" | "closed" | "incompatible" | "unreachable";

export interface PlannedEnvironment {
  name: string;
  url: string;
  key: string;
  state: ExpectedState;
  /** For an environment that is up: the revision of its admin API. */
  revision?: number;
}

/** An environment of the shop: the project it is in, and which of its two it is. */
interface ShopEnvironmentPlan extends PlannedEnvironment {
  project: "shop" | "older" | "broken";
  slot: Slot;
}

/**
 * The projects of most tests: a shop, one environment per state. Two environments of a project
 * are read by the tool: the six states take three projects, the shop and two named after it.
 */
export const SHOP = {
  name: "Boutique",
  projects: { shop: "Boutique", older: "Boutique d'avant", broken: "Boutique en panne" },
  environments: {
    staging: {
      project: "shop",
      slot: "staging",
      name: "Staging",
      url: `${ADMIN_ORIGIN}/ok`,
      key: ADMIN_KEY,
      state: "up",
      revision: 1,
    },
    production: {
      project: "shop",
      slot: "production",
      name: "Production",
      url: `${ADMIN_ORIGIN}/ok`,
      key: WRONG_KEY,
      state: "refused",
    },
    old: {
      project: "older",
      slot: "staging",
      name: "Ancienne",
      url: `${ADMIN_ORIGIN}/old`,
      key: ADMIN_KEY,
      state: "up",
      revision: 0,
    },
    closed: {
      project: "older",
      slot: "production",
      name: "Fermée",
      url: `${ADMIN_ORIGIN}/closed`,
      key: ADMIN_KEY,
      state: "closed",
    },
    garbage: {
      project: "broken",
      slot: "staging",
      name: "Illisible",
      url: `${ADMIN_ORIGIN}/garbage`,
      key: ADMIN_KEY,
      state: "incompatible",
    },
    // The discard port, one that fetch refuses on its own, at once and without a connection (a
    // "bad port"): unreachable all the same. A connection refused is the API tests' (`nowhere`).
    unreachable: {
      project: "broken",
      slot: "production",
      name: "Injoignable",
      url: "http://127.0.0.1:9",
      key: ADMIN_KEY,
      state: "unreachable",
    },
  },
} satisfies {
  name: string;
  projects: Record<ShopEnvironmentPlan["project"], string>;
  environments: Record<string, ShopEnvironmentPlan>;
};

export type ShopEnvironment = keyof typeof SHOP.environments;
export type ShopProject = keyof typeof SHOP.projects;

/** Names as long as the forms allow, or near: what crumbs, cards and the sidebar must hold. */
export const LONG = {
  name: "Réseau de franchises du Nord-Est · plateforme logistique régionale",
  /** Its card as full as its settings allow: 200 characters, eight tags of 24 or near, a group. */
  card: {
    description:
      "Les commandes, les stocks et les livraisons des franchises du Nord-Est, de l'entrepôt régional jusqu'aux magasins, avec le suivi des retours, des réclamations et des factures de chaque franchisé.",
    tags: [
      "logistique-régionale",
      "franchises-du-nord-est",
      "entrepôt",
      "livraisons",
      "retours-et-réclamations",
      "facturation",
      "magasins",
      "client",
    ],
    group: "Clients du Nord-Est · logistique",
  },
  environment: {
    name: "Préproduction de la plateforme logistique du Nord",
    url: `${ADMIN_ORIGIN}/ok`,
    key: ADMIN_KEY,
    state: "up",
    revision: 1,
  } satisfies PlannedEnvironment,
};

/**
 * A project of live runs per Playwright project, so that tests of different widths add runs
 * without seeing each other's: its Staging at `/live/<project name>` on the fake. Its Production,
 * left as it came, is the one a test of that width gives an address and a key.
 */
export const LIVE = { name: (project: string) => `Direct · ${project}` };

export function liveEnvironment(project: string): PlannedEnvironment {
  return {
    name: project,
    url: `${ADMIN_ORIGIN}/live/${encodeURIComponent(project)}`,
    key: ADMIN_KEY,
    state: "up",
    revision: 1,
  };
}

/** What the global setup created, handed to the workers through E2E_FIXTURE. */
export interface E2eFixture {
  /** The shop, and each environment of its states with the project it is in. */
  shop: {
    id: string;
    environments: Record<ShopEnvironment, { projectId: string; environmentId: string }>;
  };
  long: { id: string; environment: string };
  /**
   * By Playwright project: the environment and the scope of the fake it reads, and the
   * Production of its project, which deploys nothing.
   */
  live: Record<
    string,
    { projectId: string; environmentId: string; control: string; production: string }
  >;
  /** A project of revision 3: two APIs that describe themselves and a site, in one environment. */
  flux: { id: string; environment: string };
}

/** The project of the Flux: its applications, which `fluxProject` deploys. */
export const FLUX = {
  name: "Flux",
  applications: [
    { slug: "api", name: "API principale", type: "api", group: "Commandes" },
    { slug: "shipping", name: "Expéditions", type: "api", group: "Commandes" },
    { slug: "site", name: "Site", type: "web", group: null },
  ],
} as const;

/**
 * What the Staging of the Flux deploys, given the ids of its applications by slug: each API at
 * `/r2/<slug>` of the fake (revision 3, its own description), the site at a page that answers.
 */
export function fluxDeployments(ids: Record<string, string>) {
  return FLUX.applications.map(({ slug, type }) =>
    type === "api"
      ? {
          application: ids[slug],
          deployed: true,
          url: `${ADMIN_ORIGIN}/r2/${slug}`,
          key: ADMIN_KEY,
        }
      : { application: ids[slug], deployed: true, url: `${ADMIN_ORIGIN}/health` },
  );
}

export const FIXTURE_VARIABLE = "E2E_FIXTURE";

/** The ids of what the global setup created: in a test, never at the top of a spec file. */
export function readFixture(): E2eFixture {
  const value = process.env[FIXTURE_VARIABLE];
  if (!value) {
    throw new Error(`No ${FIXTURE_VARIABLE}: the global setup of playwright.config.ts did not run`);
  }
  return JSON.parse(value) as E2eFixture;
}
