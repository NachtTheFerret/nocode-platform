import type { OpenApiDocument } from "#src/projects/routes";

/** A document as a generated API serves it: its routes, the admin API's, and their schemas. */
export const OPENAPI: OpenApiDocument = {
  openapi: "3.0.0",
  info: { title: "API", version: "1.0.0" },
  paths: {
    "/orders/{id}": {
      parameters: [{ name: "id", in: "path", schema: { type: "string", format: "uuid" } }],
      get: {
        operationId: "getOrder",
        parameters: [
          { name: "expand", in: "query", required: false, schema: { type: "boolean" } },
          {
            name: "id",
            in: "path",
            required: true,
            description: "Son id",
            schema: { type: "string" },
          },
        ],
        responses: { "200": { description: "" } },
      },
    },
    "/orders": {
      post: {
        operationId: "createOrder",
        tags: ["orders"],
        summary: "Créer une commande",
        description: "# Créer\n\nRéserve le **stock**.",
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/CreateOrderBody" } },
          },
        },
        responses: {
          "400": { description: "An input that is not valid" },
          "201": {
            description: "",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Order" } } },
          },
        },
      },
      get: { operationId: "listOrders", responses: { "200": { description: "" } } },
    },
    "/admin/v1/meta": {
      get: { operationId: "readMeta", tags: ["admin"], responses: { "200": { description: "" } } },
    },
  },
  components: {
    schemas: {
      CreateOrderBody: {
        type: "object",
        properties: {
          product_id: { type: "string", format: "uuid" },
          quantity: { type: "integer", minimum: 1 },
        },
        required: ["product_id", "quantity"],
      },
      Order: {
        type: "object",
        properties: {
          id: { type: "string" },
          // An order whose lines are orders: followed once, then named.
          lines: { type: "array", items: { $ref: "#/components/schemas/Order" } },
        },
      },
    },
  },
};
