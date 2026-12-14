import type { ApplicationRoute } from "@repo/schemas";
import { z } from "zod";

/** The methods a route of a generated API answers. */
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

/** Where a parameter of a route is read. */
const PLACES = new Set(["path", "query", "header", "cookie"]);

/** How deep a schema is followed: a document that nests further is cut there. */
const MAX_DEPTH = 12;

/**
 * How many nodes one reading of a document resolves, all its routes together: a schema named
 * many times by others that are named many times grows with each level, and is cut there.
 */
const MAX_NODES = 200_000;

/** Where the body of a route and the content of a response put their schema: under `content`. */
const CONTENT_DEPTH = 3;

/** Where a parameter puts its schema: right under it. */
const PARAMETER_DEPTH = 1;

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

/** One reading of a document: the document, and the nodes it has resolved so far. */
interface Context {
  readonly document: OpenApiDocument;
  nodes: number;
}

/** Counts one more node of the reading: whether it is still within `MAX_NODES`. */
function spend(context: Context) {
  context.nodes += 1;
  return context.nodes <= MAX_NODES;
}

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
 * `x-recursive`: the console says it rather than following it. What lies deeper than `MAX_DEPTH`,
 * or past the `MAX_NODES` of the reading, is an empty schema.
 */
function resolved(
  context: Context,
  value: unknown,
  seen: readonly string[] = [],
  depth = 0,
): unknown {
  if (!spend(context) || depth > MAX_DEPTH) {
    return {};
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolved(context, item, seen, depth + 1));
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
    const found = resolved(context, targetOf(context.document, ref), [...seen, ref], depth + 1);
    return isObject(found) ? { ...found, title: text(found.title) ?? name } : { title: name };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, resolved(context, item, seen, depth + 1)]),
  );
}

/**
 * What a parameter, a body or a response is, past the references that name it: their chain
 * followed, not what it holds, so that it costs no node of the reading. A reference that names
 * nothing is an empty object, as is a chain longer than `MAX_DEPTH`, one that comes back to itself
 * among them.
 */
function followed(document: OpenApiDocument, value: unknown): unknown {
  let at = value;
  for (let step = 0; isObject(at) && typeof at.$ref === "string"; step++) {
    if (step === MAX_DEPTH) {
      return {};
    }
    const target = targetOf(document, at.$ref);
    at = isObject(target) ? target : {};
  }
  return at;
}

/** A schema of the document as the console reads it: an object, its references replaced. */
function schemaOf(context: Context, schema: unknown, depth: number) {
  const found = resolved(context, schema, [], depth);
  return isObject(found) ? found : null;
}

/** The JSON schema of a content, when it is JSON. */
function jsonOf(context: Context, content: unknown) {
  const media = isObject(content) ? content["application/json"] : undefined;
  return isObject(media) ? schemaOf(context, media.schema, CONTENT_DEPTH) : null;
}

type Parameter = ApplicationRoute["parameters"][number];

/** A parameter of a route, its schema as the document gives it: not read yet. */
type UnreadParameter = Omit<Parameter, "schema"> & { schema: unknown };

/** A parameter of a route, past the references that name it; none when it cannot be read. */
function parameterOf(document: OpenApiDocument, raw: unknown): UnreadParameter | null {
  const parameter = followed(document, raw);
  if (
    !isObject(parameter) ||
    typeof parameter.name !== "string" ||
    typeof parameter.in !== "string" ||
    !PLACES.has(parameter.in)
  ) {
    return null;
  }
  return {
    name: parameter.name,
    in: parameter.in as Parameter["in"],
    required: parameter.required === true || parameter.in === "path",
    description: text(parameter.description),
    schema: parameter.schema,
  };
}

/** The order of the methods on a path: as a reader expects them. */
const rank = (method: string) => METHODS.indexOf(method.toLowerCase() as (typeof METHODS)[number]);

/**
 * The routes of the API as its OpenAPI document gives them: what each takes (parameters, body)
 * and gives (responses), its summary and its documentation. The routes of the admin API (tagged
 * `admin`) are listed too, marked `system` (ADR 0022): the console shows them apart. The schemas of all the routes share
 * the `MAX_NODES` of the reading: past them, a route keeps what it is, its schemas empty.
 */
export function routesOf(document: OpenApiDocument): ApplicationRoute[] {
  const context: Context = { document, nodes: 0 };
  const routes: ApplicationRoute[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const operation = item[method];
      if (!isObject(operation)) {
        continue;
      }
      const tags = Array.isArray(operation.tags) ? operation.tags : [];
      const system = tags.includes("admin");
      // Those of the operation take the place of those of the path, by name and place; only the
      // schemas of those kept are read.
      const parameters = new Map<string, UnreadParameter>();
      const own = Array.isArray(operation.parameters) ? operation.parameters : [];
      for (const raw of [...shared, ...own]) {
        const parameter = parameterOf(document, raw);
        if (parameter) {
          parameters.set(`${parameter.in} ${parameter.name}`, parameter);
        }
      }
      const body = followed(document, operation.requestBody);
      const responses = isObject(operation.responses) ? operation.responses : {};
      routes.push({
        method: method.toUpperCase(),
        path,
        operationId: text(operation.operationId),
        // The generated controller of a module is tagged with its path.
        module: text(tags.find((tag) => typeof tag === "string" && tag !== "admin")),
        system,
        summary: text(operation.summary),
        description: text(operation.description),
        parameters: [...parameters.values()].map((parameter) => ({
          ...parameter,
          schema: schemaOf(context, parameter.schema, PARAMETER_DEPTH),
        })),
        body: isObject(body)
          ? { required: body.required === true, schema: jsonOf(context, body.content) }
          : null,
        responses: Object.entries(responses)
          .map(([status, raw]) => {
            const response = followed(document, raw);
            return {
              status,
              description: isObject(response) ? text(response.description) : null,
              schema: isObject(response) ? jsonOf(context, response.content) : null,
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
