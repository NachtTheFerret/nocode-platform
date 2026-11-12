import type { Catalog, Event, Field, Fields, Step, Table, Value, Workflow } from "@repo/definition";

import { fieldSchema, objectSchema } from "./fields";
import { type Place, RUNTIME_IMPORT, workflowFile } from "./layout";
import { camelCase, eventVariable, pascalCase, workflowClass } from "./names";
import { Imports, isExpr, isRef, json, propertyName } from "./source";

const AUTOMATIC: Fields = { id: { type: "uuid" }, created_at: { type: "datetime" } };

function rowFields(table: Table | undefined): Fields | undefined {
  return table && { ...AUTOMATIC, ...table.columns };
}

/**
 * Calls `visit` on every step of a list, however deep, but not in an undo: an undo that fails is
 * only logged, so its refusals never answer the request, and its values are not the response's.
 */
function walk(list: Step[], visit: (step: Step) => void) {
  for (const step of list) {
    visit(step);
    if ("steps" in step) {
      walk(step.steps, visit);
    }
    if (step.op === "if") {
      walk(step.then, visit);
      walk(step.else ?? [], visit);
    }
    if (step.op === "try") {
      walk(step.catch ?? [], visit);
      walk(step.finally ?? [], visit);
    }
  }
}

interface Output {
  fields: Fields;
  nullable: boolean;
}

/** The named values a response may be built from, when their fields are known. */
function outputsOf(workflow: Workflow, catalog: Catalog) {
  const outputs = new Map<string, Output>([
    ["input", { fields: workflow.input ?? {}, nullable: false }],
  ]);
  const skipped = new Set<string>();
  walk(workflow.steps, (step) => {
    if ("on_failure" in step && step.on_failure?.action === "skip") {
      skipped.add(step.id);
      if (step.op === "transaction") {
        step.steps.forEach((inner) => skipped.add(inner.id));
      }
    }
    const add = (fields: Fields | undefined, nullable = false) => {
      if (fields) {
        outputs.set(step.id, { fields, nullable: nullable || skipped.has(step.id) });
      }
    };
    switch (step.op) {
      case "db.get":
        add(rowFields(catalog.tables.get(step.table)), !step.or_fail);
        break;
      case "db.insert":
        add(rowFields(catalog.tables.get(step.table)));
        break;
      case "db.update":
        add({ count: { type: "int" } });
        break;
      case "code":
        add(step.output);
        break;
      default:
        break;
    }
  });
  return outputs;
}

function responseSchema(value: Value, outputs: Map<string, Output>): string {
  if (isRef(value)) {
    const [name, field, ...rest] = value.ref.split(".") as [string, string?, ...string[]];
    const output = outputs.get(name);
    if (!output) {
      return "z.any()";
    }
    if (field === undefined) {
      const whole = objectSchema(output.fields, "response");
      return output.nullable ? `${whole}.nullable()` : whole;
    }
    const known = output.fields[field];
    if (!known || rest.length > 0) {
      return "z.any()";
    }
    const schema = fieldSchema(known, "response");
    // `row?.field` gives undefined, and the key is gone from the JSON.
    return output.nullable ? `${schema}.nullish()` : schema;
  }
  if (isExpr(value)) {
    return "z.any()";
  }
  if (Array.isArray(value)) {
    return "z.array(z.any())";
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).map(
      ([key, item]) => `${propertyName(key)}: ${responseSchema(item, outputs)}`,
    );
    return `z.object({ ${entries.join(", ")} })`;
  }
  if (value === null) {
    return "z.null()";
  }
  return `z.${typeof value}()`;
}

/** The refusals of a workflow, for its documentation. */
function refusals(workflow: Workflow) {
  const found = new Map<number, string>();
  walk(workflow.steps, (step) => {
    if (step.op === "fail") {
      found.set(step.status, typeof step.message === "string" ? step.message : "Refused");
    }
    if (step.op === "db.get" && step.or_fail) {
      found.set(step.or_fail.status, step.or_fail.message ?? "Refused");
    }
  });
  return found;
}

const SUCCESS_DECORATOR = (method: string) =>
  method === "POST" ? "ApiCreatedResponse" : "ApiOkResponse";

const HAS_BODY = new Set(["POST", "PUT", "PATCH"]);

function pick(fields: Fields, names: (name: string) => boolean) {
  return Object.fromEntries(Object.entries(fields).filter(([name]) => names(name)));
}

/** What OpenAPI says of a field of the path or of the query. */
function urlSchema(field: Field): Record<string, unknown> {
  switch (field.type) {
    case "uuid":
      return { type: "string", format: "uuid" };
    case "string":
      return { type: "string" };
    case "int":
      return { type: "integer" };
    case "number":
      return { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "datetime":
      return { type: "string", format: "date-time" };
    case "enum":
      return { type: "string", enum: field.values };
    case "json":
      return {};
  }
}

/** The controller of a module: one route per workflow run in a request. */
export function controllerSource(place: Place, workflows: Workflow[], catalog: Catalog) {
  const imports = new Imports();
  const nest = (item: string) => imports.add("@nestjs/common", item);
  const swagger = (item: string) => imports.add("@nestjs/swagger", item);
  nest("Controller");
  nest("Inject");
  imports.add("#src/workflows/workflows.module", "Workflows");

  const schemas: string[] = [];
  const methods = workflows.map((workflow) => {
    if (workflow.trigger.type !== "http") {
      throw new Error(`${workflow.id} is not triggered by HTTP`);
    }
    const { method, path } = workflow.trigger;
    const name = pascalCase(workflow.id);
    const camel = camelCase(workflow.id);
    const workflowName = imports.add(
      workflowFile(place, workflow.id).alias,
      workflowClass(workflow.id),
    );

    const fields = workflow.input ?? {};
    const inPath = new Set([...path.matchAll(/:(\w+)/g)].map(([, param]) => param!));
    const pathFields = pick(fields, (field) => inPath.has(field));
    const restFields = pick(fields, (field) => !inPath.has(field));

    const parameters: string[] = [];
    const merged: string[] = [];
    const decorators: string[] = [];

    // What the route is for, in its OpenAPI: its label in a line, its documentation under it.
    const operation = [
      ...(workflow.label ? [`summary: ${json(workflow.label)}`] : []),
      ...(workflow.description ? [`description: ${json(workflow.description)}`] : []),
    ];
    if (operation.length > 0) {
      decorators.push(`@${swagger("ApiOperation")}({ ${operation.join(", ")} })`);
    }

    function parameter(decorator: string, variable: string, suffix: string, schema: string) {
      const id = `${camel}${suffix}`;
      const metaId = json(`${name}${suffix}`);
      schemas.push(`const ${id} = ${schema}.meta({ id: ${metaId} });`);
      parameters.push(`@${nest(decorator)}({ schema: ${id} }) ${variable}: z.infer<typeof ${id}>`);
      merged.push(`...${variable}`);
    }

    // Swagger reads a body from its schema, but neither the path nor the query: OpenAPI wants each.
    function documented(decorator: "ApiParam" | "ApiQuery", documentedFields: Fields) {
      for (const [field, definition] of Object.entries(documentedFields)) {
        const required =
          decorator === "ApiParam" || (!definition.optional && definition.default === undefined);
        const schema = json(urlSchema(definition));
        decorators.push(
          `@${swagger(decorator)}({ name: ${json(field)}, required: ${required}, schema: ${schema} })`,
        );
      }
    }

    if (Object.keys(pathFields).length > 0) {
      parameter("Param", "params", "Params", objectSchema(pathFields, "url"));
      documented("ApiParam", pathFields);
    }
    if (Object.keys(restFields).length > 0) {
      if (HAS_BODY.has(method)) {
        parameter("Body", "body", "Body", objectSchema(restFields, "body"));
      } else {
        parameter("Query", "query", "Query", objectSchema(restFields, "url"));
        documented("ApiQuery", restFields);
      }
    }

    const response = workflow.response;
    const schema =
      response === undefined ? "z.any()" : responseSchema(response, outputsOf(workflow, catalog));
    if (schema.startsWith("z.object(")) {
      const id = `${camel}Response`;
      schemas.push(`const ${id} = ${schema}.meta({ id: ${json(`${name}Response`)} });`);
      decorators.push(
        `@${nest("SerializeOptions")}({ schema: ${id} })`,
        `@${swagger(SUCCESS_DECORATOR(method))}({ standardSchema: ${id} })`,
      );
    }
    if (Object.keys(fields).length > 0) {
      decorators.push(
        `@${swagger("ApiBadRequestResponse")}({ description: "An input that is not valid" })`,
      );
    }
    for (const [status, description] of [...refusals(workflow)].toSorted(([a], [b]) => a - b)) {
      decorators.push(
        `@${swagger("ApiResponse")}({ status: ${status}, description: ${json(description)} })`,
      );
    }
    if (response !== undefined) {
      imports.add(RUNTIME_IMPORT, "toResponse");
    }

    const verb = nest(pascalCase(method.toLowerCase()));
    const input = merged.length > 1 ? `{ ${merged.join(", ")} }` : (merged[0]?.slice(3) ?? "{}");
    const call = `await this.workflows.run(${workflowName}, ${input})`;
    const result = response === undefined ? `${call};` : `return toResponse(${call});`;
    return [
      "",
      `@${verb}(${json(path)})`,
      ...decorators,
      `async ${camel}(${parameters.join(", ")}) {`,
      result,
      "}",
    ].join("\n");
  });

  if (schemas.length > 0) {
    imports.add("zod", "z");
  }
  // Its routes filed under its module in the OpenAPI: what the tool groups them by.
  const tags = place.path === undefined ? [] : [`@${swagger("ApiTags")}(${json(place.path)})`];
  return [
    imports.toString(),
    "",
    ...schemas,
    "",
    ...tags,
    "@Controller()",
    `export class ${place.className}Controller {`,
    "constructor(@Inject(Workflows) private readonly workflows: Workflows) {}",
    ...methods,
    "}",
  ].join("\n");
}

/** One event: its name and the schema of its payload. */
export function eventSource(event: Event) {
  const imports = new Imports();
  imports.add("@repo/workflow", "defineEvent");
  imports.add("zod", "z");
  const options = event.label ? `, { description: ${json(event.label)} }` : "";
  return [
    imports.toString(),
    "",
    `export const ${eventVariable(event.id)} = defineEvent(${json(event.id)}, ${objectSchema(event.payload, "payload")}${options});`,
  ].join("\n");
}
