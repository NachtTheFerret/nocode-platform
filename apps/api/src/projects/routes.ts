import type { ApplicationRoute } from "@repo/schemas";
import { z } from "zod";

/** The methods a route of a generated API answers. */
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

/** Where a parameter of a route is read. */
const PLACES = new Set(["path", "query", "header", "cookie"]);

/** How deep a schema is followed: a document that nests further is cut there. */
const MAX_DEPTH = 12;

/**
 * What the platform reads of the OpenAPI document an API serves: its paths and what they refer
 * to. The rest is read leniently: a route the platform cannot read is left out, not an error.
 */
export const openApiDocumentSchema = z.looseObject({
  openapi: z.string(),
  paths: z.record(z.string(), z.record(z.string(), z.unknown())),
});

export type OpenApiDocument = z.output<typeof openApiDocumentSchema>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

/** What a reference of the document names: `#/components/schemas/Order`, within it only. */
function targetOf(document: OpenApiDocument, ref: string): unknown {
  if (!ref.startsWith("#/")) {
    return undefined;
  }
  let at: unknown = document;
  for (const part of ref.slice(2).split("/")) {
    if (!isObject(at)) {
      return undefined;
    }
    at = at[part.replaceAll("~1", "/").replaceAll("~0", "~")];
  }
  return at;
}

/**
 * A part of the document with its references replaced by what they name, titled by their name. A
 * reference met again inside itself (an order whose lines are orders) stays its name, marked
 * `x-recursive`: the console says it rather than following it.
 */
export function resolved(
  document: OpenApiDocument,
  value: unknown,
  seen: readonly string[] = [],
  depth = 0,
): unknown {
  if (depth > MAX_DEPTH) {
    return {};
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolved(document, item, seen, depth + 1));
  }
  if (!isObject(value)) {
    return value;
  }
  if (typeof value.$ref === "string") {
    const ref = value.$ref;
    const name = ref.split("/").at(-1) ?? ref;
    if (seen.includes(ref)) {
      return { title: name, "x-recursive": true };
    }
    const found = resolved(document, targetOf(document, ref), [...seen, ref], depth + 1);
    return isObject(found) ? { ...found, title: text(found.title) ?? name } : { title: name };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, resolved(document, item, seen, depth + 1)]),
  );
}

/** The JSON schema of a content, when it is JSON. */
function jsonOf(document: OpenApiDocument, content: unknown) {
  const schema = isObject(content) ? content["application/json"] : undefined;
  const found = isObject(schema) ? resolved(document, schema.schema) : undefined;
  return isObject(found) ? found : null;
}

/** The order of the methods on a path: as a reader expects them. */
const rank = (method: string) => METHODS.indexOf(method.toLowerCase() as (typeof METHODS)[number]);

/**
 * The routes of the API as its OpenAPI document gives them: what each takes (parameters, body)
 * and gives (responses), its summary and its documentation. The routes of the admin API (tagged
 * `admin`) are the platform's, not the project's: left out.
 */
export function routesOf(document: OpenApiDocument): ApplicationRoute[] {
  const routes: ApplicationRoute[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const operation = item[method];
      if (!isObject(operation)) {
        continue;
      }
      const tags = Array.isArray(operation.tags) ? operation.tags : [];
      if (tags.includes("admin")) {
        continue;
      }
      // Those of the operation take the place of those of the path, by name and place.
      const parameters = new Map<string, ApplicationRoute["parameters"][number]>();
      const own = Array.isArray(operation.parameters) ? operation.parameters : [];
      for (const raw of [...shared, ...own]) {
        const parameter = resolved(document, raw);
        if (
          !isObject(parameter) ||
          typeof parameter.name !== "string" ||
          typeof parameter.in !== "string" ||
          !PLACES.has(parameter.in)
        ) {
          continue;
        }
        parameters.set(`${parameter.in} ${parameter.name}`, {
          name: parameter.name,
          in: parameter.in as ApplicationRoute["parameters"][number]["in"],
          required: parameter.required === true || parameter.in === "path",
          description: text(parameter.description),
          schema: isObject(parameter.schema) ? parameter.schema : null,
        });
      }
      const body = resolved(document, operation.requestBody);
      const responses = isObject(operation.responses) ? operation.responses : {};
      routes.push({
        method: method.toUpperCase(),
        path,
        operationId: text(operation.operationId),
        // The generated controller of a module is tagged with its path.
        module: text(tags.find((tag) => typeof tag === "string" && tag !== "admin")),
        summary: text(operation.summary),
        description: text(operation.description),
        parameters: [...parameters.values()],
        body: isObject(body)
          ? { required: body.required === true, schema: jsonOf(document, body.content) }
          : null,
        responses: Object.entries(responses)
          .map(([status, raw]) => {
            const response = resolved(document, raw);
            return {
              status,
              description: isObject(response) ? text(response.description) : null,
              schema: isObject(response) ? jsonOf(document, response.content) : null,
            };
          })
          .toSorted((a, b) => a.status.localeCompare(b.status)),
      });
    }
  }
  return routes.toSorted(
    (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || rank(a.method) - rank(b.method),
  );
}
