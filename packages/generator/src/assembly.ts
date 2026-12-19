import { json } from "./source";

// The files that put the modules together, written whole from the definition: no markers or
// anchors in the files of the base. A regeneration merges them with what the project changed by
// hand (project.ts).

export interface Import {
  name: string;
  from: string;
}

/** What a Nest module of the project holds. */
export interface ModuleParts {
  controller: Import | undefined;
  /** Its workflows, old versions included. */
  workflows: Import[];
  /**
   * Its own events, and those of other apps' modules its workflows use: it declares them to the
   * engine.
   */
  events: Import[];
  /** The modules under it. */
  children: Import[];
}

/** One line per file, with all that is taken from it. */
function importLines(imports: Import[]) {
  const byFile = new Map<string, string[]>();
  for (const { name, from } of imports) {
    byFile.set(from, [...(byFile.get(from) ?? []), name]);
  }
  return [...byFile].map(([from, names]) => `import { ${names.join(", ")} } from ${json(from)};`);
}

const WORKFLOWS_MODULE: Import = {
  name: "WorkflowsModule",
  from: "#src/workflows/workflows.module",
};

/** The entries of `@Module({ … })`, the empty ones left out, and what they import. */
function moduleEntries({ controller, workflows, events, children }: ModuleParts) {
  const imports = [
    ...(events.length > 0
      ? [`WorkflowsModule.forFeature({ events: [${events.map((e) => e.name).join(", ")}] })`]
      : []),
    ...children.map((child) => child.name),
  ];
  const entries: [string, string[]][] = [
    ["imports", imports],
    ["controllers", controller ? [controller.name] : []],
    ["providers", workflows.map((workflow) => workflow.name)],
  ];
  const used = [
    ...(events.length > 0 ? [WORKFLOWS_MODULE] : []),
    ...events,
    ...children,
    ...(controller ? [controller] : []),
    ...workflows,
  ];
  return { entries: entries.filter(([, items]) => items.length > 0), used };
}

/** A module of the project: its controller, its workflows, its events, the modules under it. */
export function moduleSource(className: string, parts: ModuleParts) {
  const { entries, used } = moduleEntries(parts);
  return [
    `import { Module } from "@nestjs/common";`,
    "",
    ...importLines(used),
    "",
    `@Module({ ${entries.map(([key, items]) => `${key}: [${items.join(", ")}]`).join(", ")} })`,
    `export class ${className}Module {}`,
  ].join("\n");
}

/**
 * The module of the app: the infrastructure and the admin API, then the modules of the project and
 * its root.
 */
export function appModuleSource(parts: ModuleParts) {
  const { entries, used } = moduleEntries(parts);
  const own = new Map(entries);
  const imports = [
    "EnvModule",
    // The lines go to the standard output, and to the end of the log the admin API reads.
    "LoggerModule.forRootAsync({ inject: [ENV], useFactory: (env: ApiEnv) => ({ pinoHttp: [createLoggerOptions(env.LOG_LEVEL), logDestination()] }) })",
    "DatabaseModule",
    "ValkeyModule",
    "WorkflowsModule",
    "HealthModule",
    "AdminModule",
    "TelemetryModule",
    ...(own.get("imports") ?? []),
  ];
  const lists = (key: string) => {
    const items = own.get(key);
    return items ? [`${key}: [${items.join(", ")}],`] : [];
  };
  return [
    `import { Module, StandardSchemaSerializerInterceptor, StandardSchemaValidationPipe } from "@nestjs/common";`,
    `import { APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";`,
    `import { createLoggerOptions } from "@repo/logger";`,
    `import { LoggerModule } from "nestjs-pino";`,
    "",
    `import { AdminModule } from "#src/admin/admin.module";`,
    `import { logDestination } from "#src/admin/log-tail";`,
    `import { DatabaseModule } from "#src/database";`,
    `import { type ApiEnv, ENV, EnvModule } from "#src/env";`,
    `import { HealthModule } from "#src/health/health.module";`,
    `import { TelemetryModule } from "#src/telemetry.module";`,
    `import { ValkeyModule } from "#src/valkey";`,
    ...importLines([WORKFLOWS_MODULE, ...used.filter((item) => item !== WORKFLOWS_MODULE)]),
    "",
    "@Module({",
    `imports: [${imports.join(", ")}],`,
    ...lists("controllers"),
    "providers: [",
    "{ provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },",
    "{ provide: APP_INTERCEPTOR, useClass: StandardSchemaSerializerInterceptor },",
    ...(own.get("providers") ?? []).map((name) => `${name},`),
    "],",
    "})",
    "export class AppModule {}",
  ].join("\n");
}

/**
 * The package of a module several apps use: its events, and its blocks, written by hand, which
 * may read the tables. Nothing to build: the apps take its TypeScript as it is.
 */
export function packageFiles(name: string, withBlocks: boolean) {
  const manifest = {
    name: `@repo/${name}`,
    private: true,
    type: "module",
    exports: { "./*": "./src/*.ts" },
    scripts: { lint: "oxlint", typecheck: "tsc --noEmit" },
    dependencies: {
      ...(withBlocks ? { "@repo/db": "workspace:*" } : {}),
      "@repo/workflow": "workspace:*",
      zod: "catalog:",
    },
    devDependencies: { "@repo/tsconfig": "workspace:*", "@types/node": "catalog:" },
  };
  const tsconfig = {
    extends: "@repo/tsconfig/library.json",
    compilerOptions: { types: ["node"] },
    include: ["src"],
  };
  return [
    { path: `packages/${name}/package.json`, content: JSON.stringify(manifest, null, 2) },
    { path: `packages/${name}/tsconfig.json`, content: JSON.stringify(tsconfig, null, 2) },
  ];
}

/** What drizzle-kit reads: the tables of the project, and those of the engine if it has one. */
export function schemaSource(tables: string[], engine = true) {
  return [
    "// The tables of the project, one file each in tables/, exported here for drizzle-kit.",
    ...tables.map((id) => `export * from ${json(`./tables/${id}.table`)};`),
    ...(engine
      ? [
          "// Those of the workflow engine, which share these migrations.",
          `export * from "@repo/workflow/tables";`,
        ]
      : []),
    // With nothing to export, the file would be no module.
    ...(engine || tables.length > 0 ? [] : ["export {};"]),
  ].join("\n");
}

/**
 * `src/identity.ts`: which app of the project this is, as the definition says. Its admin API tells
 * it, so that a client that reached another app than the one it meant sees it.
 */
export function identitySource(app: {
  id: string;
  port: number;
  modules: readonly string[] | undefined;
}) {
  // The main app lists no module: it serves the root, and every module no app lists.
  const serves = `{ root: ${app.modules === undefined}, modules: ${json(app.modules ?? [])} }`;
  return [
    `import type { Identity } from "#src/admin/app-description";`,
    "",
    "export const IDENTITY: Identity = {",
    `  id: ${json(app.id)},`,
    `  port: ${app.port},`,
    `  serves: ${serves},`,
    "};",
    "",
  ].join("\n");
}
