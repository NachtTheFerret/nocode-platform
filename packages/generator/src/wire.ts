export interface WiringFiles {
  read(path: string): string;
  write(path: string, content: string): void;
}

function requireAnchor(path: string, content: string, anchor: string | RegExp) {
  const found = typeof anchor === "string" ? content.includes(anchor) : anchor.test(content);
  if (!found) {
    throw new Error(`Cannot connect the generated code: ${path} has no ${String(anchor)}`);
  }
}

const SCHEMA = "packages/db/src/schema.ts";
const APP_MODULE = "apps/api/src/app.module.ts";
const DEFINITIONS = "apps/api/src/workflows/definitions.ts";
const HEALTH_IMPORT = `import { HealthModule } from "#src/health/health.module";`;

/** Connects the generated folders to the files of the template. Does nothing the second time. */
export function wireProject(files: WiringFiles) {
  const schema = files.read(SCHEMA);
  const schemaLine = `export * from "./generated";`;
  if (!schema.includes(schemaLine)) {
    files.write(SCHEMA, `${schema.trimEnd()}\n${schemaLine}\n`);
  }

  const appModule = files.read(APP_MODULE);
  if (!appModule.includes("GeneratedModule")) {
    requireAnchor(APP_MODULE, appModule, HEALTH_IMPORT);
    requireAnchor(APP_MODULE, appModule, "    HealthModule,\n");
    // At its sorted place: the formatter would move it, with the feature marker above it.
    files.write(
      APP_MODULE,
      appModule
        .replace(
          HEALTH_IMPORT,
          `import { GeneratedModule } from "#src/generated/module";\n${HEALTH_IMPORT}`,
        )
        .replace("    HealthModule,\n", "    HealthModule,\n    GeneratedModule,\n"),
    );
  }

  const definitions = files.read(DEFINITIONS);
  if (!definitions.includes("generatedWorkflows")) {
    const workflows = /(workflows: readonly WorkflowDefinition\[\] = \[)/;
    const events = /(events: readonly EventDefinition\[\] = \[)/;
    requireAnchor(DEFINITIONS, definitions, workflows);
    requireAnchor(DEFINITIONS, definitions, events);
    files.write(
      DEFINITIONS,
      `import { generatedEvents, generatedWorkflows } from "#src/generated/index";\n${definitions
        .replace(workflows, "$1...generatedWorkflows, ")
        .replace(events, "$1...generatedEvents, ")}`,
    );
  }
}
