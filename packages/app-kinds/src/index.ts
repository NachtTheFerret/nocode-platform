/**
 * The kinds of application the platform knows (ADR 0032): how it recognises one in `apps/<id>`,
 * what family it belongs to, and what it can do. The rest of the platform asks a kind or a family
 * what it can do, never which framework it is, so that a new kind (FastAPI, later those an addon
 * brings) is one more entry here rather than a change in every package.
 */

/**
 * What an application is to the console: an API or a web app. It is what the platform keeps of an
 * application today (`applications.type`); the kind itself is kept from ADR 0032's step 4.
 */
export const APPLICATION_FAMILIES = ["api", "web"] as const;
export type ApplicationFamily = (typeof APPLICATION_FAMILIES)[number];

/**
 * What an application can do for the platform.
 *
 * - `admin`: it serves the admin API, `/admin/v1`, behind the key of its environment: its
 *   description, its runs, its data, its measures, its logs and, in development, the test mode.
 *   Without it, the platform only asks its address whether it answers.
 */
export const CAPABILITIES = ["admin"] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** A kind of application. */
export type AppKind = {
  /** Its identifier, fixed: what the platform will keep of an application. */
  id: string;
  /** Its name, that of its framework: the same in every language. */
  label: string;
  family: ApplicationFamily;
  /**
   * The language its code is written in. TypeScript is the platform's own: its kinds share the
   * packages of the project, and the editor reads their code. A kind of another language is a
   * guest: it brings its own libraries in its folder, and the platform builds, runs and watches it.
   */
  language: "typescript" | "python";
  capabilities: readonly Capability[];
  /**
   * How its folder is recognised without saying it: by the dependencies of its manifest, all of
   * them needed. The kinds are tried in their order in `APP_KINDS`: the more specific first. A
   * kind without it is recognised only when the manifest names it (`kindOfManifest`).
   */
  detect?: { manifest: "package.json"; dependencies: readonly string[] };
  /**
   * How Dev runs it from its folder, once the project is built: none, Dev does not run it. A
   * command is its program then its arguments; `node` is the executor's own Node.
   */
  run?: {
    /** The file its build leaves: without it, the folder was not built (a version before it). */
    built: string;
    start: readonly string[];
    /** What applies the migrations of the project once, before it starts, and the file it needs. */
    migrate?: { requires: string; command: readonly string[] };
  };
};

/** An API of the tool: NestJS, and the engine whose admin API it serves. */
const nestjs: AppKind = {
  id: "nestjs",
  label: "NestJS",
  family: "api",
  language: "typescript",
  capabilities: ["admin"],
  detect: { manifest: "package.json", dependencies: ["@nestjs/core", "@repo/workflow"] },
  run: {
    built: "dist/main.js",
    start: ["node", "dist/main.js"],
    // Generated APIs since 2026-12-14; they share the migrations of @repo/db.
    migrate: { requires: "dist/migrate.js", command: ["node", "dist/migrate.js"] },
  },
};

/** A site, built by Vite. */
const vite: AppKind = {
  id: "vite",
  label: "Vite",
  family: "web",
  language: "typescript",
  capabilities: [],
  detect: { manifest: "package.json", dependencies: ["vite"] },
};

/**
 * An API in Python, a guest: its `package.json` names it, and only gives Turborepo the scripts
 * that call uv; its dependencies are in its `pyproject.toml`. Its admin API serves the features it
 * lists, its workflows stay in the APIs of the tool.
 */
const fastapi: AppKind = {
  id: "fastapi",
  label: "FastAPI",
  family: "api",
  language: "python",
  capabilities: ["admin"],
  run: {
    built: ".venv/pyvenv.cfg",
    start: ["uv", "run", "--no-sync", "python", "-m", "app"],
  },
};

/** Every kind, in the order they are tried on a folder. */
export const APP_KINDS: readonly AppKind[] = [nestjs, vite, fastapi];

/** The dependencies a `package.json`, parsed, lists: those of development too. */
export function dependenciesOf(manifest: Record<string, unknown>): Set<string> {
  return new Set(
    ["dependencies", "devDependencies"].flatMap((key) => {
      const listed = manifest[key];
      return typeof listed === "object" && listed !== null ? Object.keys(listed) : [];
    }),
  );
}

/** The kind of a folder whose manifest lists these dependencies; none: it is of no kind known. */
export function detectKind(
  manifest: NonNullable<AppKind["detect"]>["manifest"],
  dependencies: ReadonlySet<string>,
): AppKind | undefined {
  return APP_KINDS.find(
    (kind) =>
      kind.detect !== undefined &&
      kind.detect.manifest === manifest &&
      kind.detect.dependencies.every((name) => dependencies.has(name)),
  );
}

/**
 * The kind of a folder by its `package.json`, parsed: the one its `nocode.kind` names, which the
 * tool writes in the folders it makes, else the one its dependencies tell. A name no kind has
 * tells nothing: an addon gone, say.
 */
export function kindOfManifest(manifest: Record<string, unknown>): AppKind | undefined {
  const declared = manifest["nocode"];
  if (typeof declared === "object" && declared !== null && !Array.isArray(declared)) {
    const named = APP_KINDS.find(
      (kind) => kind.id === (declared as Record<string, unknown>)["kind"],
    );
    if (named) return named;
  }
  return detectKind("package.json", dependenciesOf(manifest));
}

/**
 * Whether the applications of a family can do this. As long as the platform keeps only the
 * family, it is so when every kind of that family can.
 */
export function familyCan(family: ApplicationFamily, capability: Capability): boolean {
  const kinds = APP_KINDS.filter((kind) => kind.family === family);
  return kinds.length > 0 && kinds.every((kind) => kind.capabilities.includes(capability));
}

/** Whether an application, by its family, serves the admin API. */
export function servesAdmin(application: { type: ApplicationFamily }): boolean {
  return familyCan(application.type, "admin");
}
