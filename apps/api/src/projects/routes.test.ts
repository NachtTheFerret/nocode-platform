import { describe, expect, it } from "vitest";

import { routesOf } from "#src/projects/routes";
import { OPENAPI } from "#src/projects/routes.fixture";

describe("the routes of an API, from its OpenAPI", () => {
  it("gives each route, by path then method, without those of the admin API", () => {
    expect(routesOf(OPENAPI).map((route) => `${route.method} ${route.path}`)).toEqual([
      "GET /orders",
      "POST /orders",
      "GET /orders/{id}",
    ]);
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
        summary: null,
        description: null,
        parameters: [],
        body: { required: false, schema: { title: "nowhere" } },
        responses: [],
      },
    ]);
  });
});
