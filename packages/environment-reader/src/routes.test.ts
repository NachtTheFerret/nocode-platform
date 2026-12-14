import { describe, expect, it } from "vitest";

import { type OpenApiDocument, routesOf } from "./routes";
import { OPENAPI } from "./routes.fixture";

/**
 * The schemas `S0` to `S<levels>`: each of the first has `n` properties that all name the next,
 * the last is a string. A few kilobytes to write, millions of nodes once every reference is
 * replaced by what it names.
 */
function fanOut(levels: number, n: number): Record<string, unknown> {
  const schemas: Record<string, unknown> = { [`S${levels}`]: { type: "string" } };
  for (let level = 0; level < levels; level++) {
    const next = { $ref: `#/components/schemas/S${level + 1}` };
    schemas[`S${level}`] = {
      type: "object",
      properties: Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, next])),
    };
  }
  return schemas;
}

const S0 = { $ref: "#/components/schemas/S0" };

/** A document whose paths are `paths`, and whose schemas fan out `levels` times by `n`. */
const fannedOut = (
  paths: OpenApiDocument["paths"],
  levels: number,
  n: number,
  components: Record<string, unknown> = {},
) => ({
  openapi: "3.0.0",
  paths,
  components: { schemas: fanOut(levels, n), ...components },
});

/** The properties of a schema as a route gives it. */
const propertiesOf = (schema: unknown) =>
  (schema as { properties: Record<string, unknown> }).properties;

/**
 * More than what a reading of these schemas writes, cut where it is: followed in full, they would
 * write tens of megabytes.
 */
const BOUND = 4_000_000;

describe("the routes of an API, from its OpenAPI", () => {
  it("gives each route, by path then method, those of the admin API marked as the system's (ADR 0022)", () => {
    const routes = routesOf(OPENAPI);
    expect(routes.map((route) => `${route.method} ${route.path}`)).toEqual([
      "GET /admin/v1/meta",
      "GET /orders",
      "POST /orders",
      "GET /orders/{id}",
    ]);
    expect(routes.map((route) => route.system)).toEqual([true, false, false, false]);
    // Its tag says what it is, not a module of the project.
    expect(routes[0]?.module).toBeNull();
  });

  it("gives what a route takes and gives, its references replaced by what they name", () => {
    const create = routesOf(OPENAPI).find((route) => route.operationId === "createOrder")!;

    expect(create).toMatchObject({
      module: "orders",
      summary: "Créer une commande",
      description: "# Créer\n\nRéserve le **stock**.",
      parameters: [],
      body: {
        required: true,
        schema: {
          title: "CreateOrderBody",
          type: "object",
          required: ["product_id", "quantity"],
        },
      },
    });
    expect(create.responses.map((response) => response.status)).toEqual(["201", "400"]);
    expect(create.responses[0]?.schema).toEqual({
      title: "Order",
      type: "object",
      properties: {
        id: { type: "string" },
        lines: { type: "array", items: { title: "Order", "x-recursive": true } },
      },
    });
    expect(create.responses[1]).toEqual({
      status: "400",
      description: "An input that is not valid",
      schema: null,
    });
  });

  it("takes the parameters of the path, those of the operation in their place, a path one always required", () => {
    const get = routesOf(OPENAPI).find((route) => route.operationId === "getOrder")!;

    expect(get.parameters).toEqual([
      { name: "id", in: "path", required: true, description: "Son id", schema: { type: "string" } },
      {
        name: "expand",
        in: "query",
        required: false,
        description: null,
        schema: { type: "boolean" },
      },
    ]);
    expect(get.body).toBeNull();
    expect(get.summary).toBeNull();
  });

  it("leaves out what it cannot read: a parameter without a name, a reference out of the document", () => {
    const routes = routesOf({
      openapi: "3.0.0",
      paths: {
        "/x": {
          get: {
            parameters: [{ in: "query" }, { name: "y", in: "body" }, { $ref: "https://far/away" }],
            requestBody: { content: { "application/json": { schema: { $ref: "#/nowhere" } } } },
            responses: "none",
          },
          trace: { responses: {} },
        },
      },
    });

    expect(routes).toEqual([
      {
        method: "GET",
        path: "/x",
        operationId: null,
        module: null,
        system: false,
        summary: null,
        description: null,
        parameters: [],
        body: { required: false, schema: { title: "nowhere" } },
        responses: [],
      },
    ]);
  });
});

describe("the routes of an OpenAPI whose schemas are named many times", () => {
  it("cuts the schema of a response that fans out, what is past the cut an empty schema", () => {
    const routes = routesOf(
      fannedOut(
        {
          "/orders": {
            get: {
              responses: {
                "200": { description: "", content: { "application/json": { schema: S0 } } },
              },
            },
          },
        },
        3,
        100,
      ),
    );

    expect(JSON.stringify(routes).length).toBeLessThan(BOUND);
    const schema = routes[0]?.responses[0]?.schema;
    expect(propertiesOf(propertiesOf(schema).p0).p0).toMatchObject({ title: "S2" });
    expect(propertiesOf(schema).p99).toEqual({});
  });

  it("cuts the schema of a query parameter that fans out, and keeps the parameter", () => {
    const routes = routesOf(
      fannedOut(
        {
          "/orders": {
            get: { parameters: [{ name: "filter", in: "query", schema: S0 }], responses: {} },
          },
        },
        4,
        40,
      ),
    );

    expect(JSON.stringify(routes).length).toBeLessThan(BOUND);
    expect(routes[0]?.parameters.map((parameter) => parameter.name)).toEqual(["filter"]);
    const schema = routes[0]?.parameters[0]?.schema;
    expect(propertiesOf(schema).p0).toMatchObject({ title: "S1" });
    expect(propertiesOf(schema).p39).toEqual({});
  });

  it("cuts the whole reading, not each route: ten such routes weigh what one does", () => {
    const route = {
      get: {
        parameters: [{ $ref: "#/components/parameters/Filter" }],
        requestBody: { required: true, content: { "application/json": { schema: S0 } } },
        responses: { "200": { $ref: "#/components/responses/Orders" } },
      },
    };
    const paths = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`/r${i}`, route]));
    const routes = routesOf(
      fannedOut(paths, 3, 100, {
        parameters: { Filter: { name: "filter", in: "query", schema: S0 } },
        responses: {
          Orders: { description: "Les commandes", content: { "application/json": { schema: S0 } } },
        },
      }),
    );

    expect(JSON.stringify(routes).length).toBeLessThan(BOUND);
    // Past the cut, a route keeps what it takes and gives, even through a reference: their
    // schemas are empty.
    expect(routes.at(-1)).toEqual({
      method: "GET",
      path: "/r9",
      operationId: null,
      module: null,
      system: false,
      summary: null,
      description: null,
      parameters: [{ name: "filter", in: "query", required: false, description: null, schema: {} }],
      body: { required: true, schema: {} },
      responses: [{ status: "200", description: "Les commandes", schema: {} }],
    });
  });
});
