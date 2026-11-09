import { json } from "./source";

// The files that put the modules together. Written whole: the generator owns the project, and
// hands nothing over to markers or anchors in the files of the template.

export interface Import {
  name: string;
  from: string;
}

/** One line per file, with all that is taken from it. */
function importLines(imports: Import[]) {
  const byFile = new Map<string, string[]>();
  for (const { name, from } of imports) {
    byFile.set(from, [...(byFile.get(from) ?? []), name]);
  }
  return [...byFile].map(([from, names]) => `import { ${names.join(", ")} } from ${json(from)};`);
}

function moduleDecorator(entries: [string, string[]][]) {
  const filled = entries.filter(([, items]) => items.length > 0);
  return `@Module({ ${filled.map(([key, items]) => `${key}: [${items.join(", ")}]`).join(", ")} })`;
}

/** A module of the project: its controller, and the modules under it. */
export function moduleSource(
  className: string,
  controller: Import | undefined,
  children: Import[],
) {
  return [
    `import { Module } from "@nestjs/common";`,
    "",
    ...importLines([...children, ...(controller ? [controller] : [])]),
    "",
    moduleDecorator([
      ["imports", children.map((child) => child.name)],
      ["controllers", controller ? [controller.name] : []],
    ]),
    `export class ${className}Module {}`,
  ].join("\n");
}

/** The module of the app: the infrastructure, then the modules of the project. */
export function appModuleSource(controller: Import | undefined, modules: Import[]) {
  const imports = [
    "EnvModule",
    "LoggerModule.forRootAsync({ inject: [ENV], useFactory: (env: ApiEnv) => ({ pinoHttp: createLoggerOptions(env.LOG_LEVEL) }) })",
    "DatabaseModule",
    "ValkeyModule",
    "WorkflowsModule",
    "HealthModule",
    ...modules.map((module) => module.name),
  ];
  const controllers = controller ? [`controllers: [${controller.name}],`] : [];
  return [
    `import { Module, StandardSchemaSerializerInterceptor, StandardSchemaValidationPipe } from "@nestjs/common";`,
    `import { APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";`,
    `import { createLoggerOptions } from "@repo/logger";`,
    `import { LoggerModule } from "nestjs-pino";`,
    "",
    `import { DatabaseModule } from "#src/database";`,
    `import { type ApiEnv, ENV, EnvModule } from "#src/env";`,
    `import { HealthModule } from "#src/health/health.module";`,
    `import { ValkeyModule } from "#src/valkey";`,
    `import { WorkflowsModule } from "#src/workflows/workflows.module";`,
    ...importLines([...modules, ...(controller ? [controller] : [])]),
    "",
    "@Module({",
    `imports: [${imports.join(", ")}],`,
    ...controllers,
    "providers: [",
    "{ provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },",
    "{ provide: APP_INTERCEPTOR, useClass: StandardSchemaSerializerInterceptor },",
    "],",
    "})",
    "export class AppModule {}",
  ].join("\n");
}

/** What drizzle-kit reads: the tables of the project, and those of the engine. */
export function schemaSource(tables: string[]) {
  return [
    "// The tables of the project, one file each in tables/, exported here for drizzle-kit.",
    ...tables.map((id) => `export * from ${json(`./tables/${id}`)};`),
    "// Those of the workflow engine, which share these migrations.",
    `export * from "@repo/workflow/tables";`,
  ].join("\n");
}

/** What the engine knows: the durable workflows, the old versions still running, every event. */
export function definitionsSource(workflows: Import[], events: Import[]) {
  return [
    `import type { EventDefinition, WorkflowDefinition } from "@repo/workflow";`,
    "",
    ...importLines([...events, ...workflows]),
    "",
    "// A workflow run in a request has no entry here: the engine only needs those it runs itself.",
    `export const workflows: readonly WorkflowDefinition[] = [${workflows.map((w) => w.name).join(", ")}];`,
    "",
    `export const events: readonly EventDefinition[] = [${events.map((e) => e.name).join(", ")}];`,
  ].join("\n");
}
