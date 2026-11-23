// oxlint-disable unicorn/no-thenable -- `then` is a key of the format, holding an array

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { servingApp, validateDefinition } from "./index";

// The documents are edited as loose JSON, to break them.
type Json = any;
type Docs = {
  project: Json;
  apps: Json[];
  tables: Json[];
  events: Json[];
  workflows: Json[];
  blocks: Json[];
};

const FIXTURES = join(import.meta.dirname, "fixtures", "boutique");

function readFolder(folder: string): Json[] {
  return readdirSync(join(FIXTURES, folder)).map((file) =>
    JSON.parse(readFileSync(join(FIXTURES, folder, file), "utf8")),
  );
}

/** A definition that is valid: `create-order`, `fulfill-order` and all the other operations. */
function boutique(): Docs {
  return {
    project: JSON.parse(readFileSync(join(FIXTURES, "project.json"), "utf8")),
    apps: readFolder("apps"),
    tables: readFolder("data"),
    events: readFolder("events"),
    workflows: readFolder("workflows"),
    blocks: readFolder("blocks"),
  };
}

function byId(documents: Json[], id: string) {
  return documents.find((document) => document.id === id);
}

/** Finds a step anywhere in a workflow. */
function stepOf(workflow: Json, id: string): Json {
  const search = (value: Json): Json => {
    if (value === null || typeof value !== "object") {
      return undefined;
    }
    if (value.op && value.id === id) {
      return value;
    }
    for (const item of Object.values(value)) {
      const found = search(item);
      if (found) {
        return found;
      }
    }
    return undefined;
  };
  return search(workflow);
}

function createOrder(docs: Docs) {
  return byId(docs.workflows, "create-order");
}

function shipOrder(docs: Docs) {
  return byId(docs.workflows, "ship-order");
}

function fulfillOrder(docs: Docs) {
  return byId(docs.workflows, "fulfill-order");
}

function issuesAfter(change: (docs: Docs) => void) {
  const docs = boutique();
  change(docs);
  return validateDefinition(docs);
}

describe("a valid definition", () => {
  it("passes: create-order, fulfill-order and every operation", () => {
    expect(validateDefinition(boutique())).toEqual([]);
  });

  it("does not ask for an optional column, nor for one with a default", () => {
    const issues = issuesAfter((d) => {
      byId(d.tables, "orders").columns.note = { type: "string", optional: true };
    });

    expect(issues).toEqual([]);
  });

  it("puts every kind of document in a module, nested or not, or at the root", () => {
    const issues = issuesAfter((d) => {
      createOrder(d).module = "shop/orders-desk";
      delete shipOrder(d).module;
      byId(d.tables, "orders").module = "shop";
      byId(d.events, "order.created").module = "shop/orders-desk";
      byId(d.blocks, "send-invoice").module = "billing";
    });

    expect(issues).toEqual([]);
  });

  it("lets a column have a name the generated code uses for variables", () => {
    const issues = issuesAfter((d) => {
      byId(d.tables, "orders").columns.z = { type: "int", optional: true };
    });

    expect(issues).toEqual([]);
  });

  it("takes a documentation for a workflow, in Markdown", () => {
    const issues = issuesAfter((d) => {
      createOrder(d).description = "# Créer une commande\n\nRéserve le **stock**.";
    });

    expect(issues).toEqual([]);
  });

  it("accepts a path parameter that is an input", () => {
    const issues = issuesAfter((d) => {
      createOrder(d).trigger.path = "/products/:product_id/orders";
    });

    expect(issues).toEqual([]);
  });

  it("reads a payload field named ref as a field, not as a reference", () => {
    const issues = issuesAfter((d) => {
      byId(d.events, "order.created").payload.ref = { type: "string", optional: true };
      stepOf(createOrder(d), "announce").payload.ref = "abc";
    });

    expect(issues).toEqual([]);
  });

  it("reads a column named ref as a column, not as a reference", () => {
    const issues = issuesAfter((d) => {
      byId(d.tables, "orders").columns.ref = { type: "string", optional: true };
      stepOf(createOrder(d), "order").values.ref = "abc";
    });

    expect(issues).toEqual([]);
  });

  it("accepts the longest duration the engine waits, and bounds that meet", () => {
    const issues = issuesAfter((d) => {
      stepOf(shipOrder(d), "cool_down").duration = "36500d";
      createOrder(d).input.code = { type: "string", min: 4, max: 4 };
    });

    expect(issues).toEqual([]);
  });

  it("accepts a default inside the bounds of its field, or on one", () => {
    const issues = issuesAfter((d) => {
      createOrder(d).input.note = { type: "string", min: 1, max: 3, default: "abc" };
      createOrder(d).input.count = { type: "int", min: 1, max: 10, default: 1 };
    });

    expect(issues).toEqual([]);
  });
});

describe("the shape of a document", () => {
  it.each<[string, (docs: Docs) => void]>([
    ["an unknown format version", (d) => (d.project.format_version = 2)],
    ["a project without a version", (d) => delete d.project.version],
    ["an app of an unknown type", (d) => (d.apps[0].type = "desktop")],
    ["an app that lists no module in its list", (d) => (d.apps[0].modules = [])],
    ["an app on a port the system keeps", (d) => (d.apps[0].port = 80)],
    ["a version that is not a positive integer", (d) => (byId(d.tables, "orders").version = 0)],
    ["a key in camelCase", (d) => (stepOf(createOrder(d), "product").orFail = { status: 404 })],
    ["an unknown operation", (d) => (stepOf(createOrder(d), "product").op = "db.drop")],
    ["a step without an id", (d) => delete stepOf(createOrder(d), "product").id],
    ["a step id that is not an identifier", (d) => (stepOf(createOrder(d), "product").id = "a-b")],
    ["a table id that is not an identifier", (d) => (byId(d.tables, "orders").id = "Orders")],
    ["a workflow id that is not a slug", (d) => (createOrder(d).id = "create order")],
    [
      "a documentation of 20 001 characters",
      (d) => (createOrder(d).description = "a".repeat(20_001)),
    ],
    // The generated code would name a class CreateOrder-Workflow.
    ["a workflow id that ends with a dash", (d) => (createOrder(d).id = "create-order-")],
    ...[
      "Orders",
      "/orders",
      "orders/",
      "orders//shipping",
      "orders/Shipping",
      "orders_list",
      "orders-",
      "shop-/orders",
    ].map((module): [string, (docs: Docs) => void] => [
      `a module that is not a path: ${module}`,
      (d) => (createOrder(d).module = module),
    ]),
    ["a column of an unknown type", (d) => (byId(d.tables, "orders").columns.quantity.type = "x")],
    ["an enum without values", (d) => (byId(d.tables, "orders").columns.status.values = [])],
    ["a duration that is not one", (d) => (stepOf(shipOrder(d), "cool_down").duration = "soon")],
    [
      "a duration longer than the engine can wait",
      (d) => (stepOf(shipOrder(d), "cool_down").duration = "999999999d"),
    ],
    ["a retry with no attempt", (d) => (stepOf(shipOrder(d), "label").retry.attempts = 0)],
    ["a status that is no failure", (d) => (stepOf(createOrder(d), "refuse").status = 200)],
    ["a path that is not one", (d) => (createOrder(d).trigger.path = "orders")],
    ...["/orders?", "/orders/:", "/orders/(id)", "/orders/:id+"].map(
      (path): [string, (docs: Docs) => void] => [
        `a path Express cannot read: ${path}`,
        (d) => (createOrder(d).trigger.path = path),
      ],
    ),
    ["a ref to a malformed path", (d) => (createOrder(d).response = { ref: "order..id" })],
    ["a ref next to another key", (d) => (createOrder(d).response = { ref: "order", x: 1 })],
    ["a ref that is not text", (d) => (createOrder(d).response = { ref: 1 })],
    ["an update that sets nothing", (d) => (stepOf(fulfillOrder(d), "reserve").set = {})],
    [
      "a retry on what has no effect",
      (d) => (stepOf(createOrder(d), "refuse").retry = { attempts: 2 }),
    ],
    ["a default of another type", (d) => (byId(d.tables, "orders").columns.quantity.default = "x")],
    [
      "a uuid default that is no uuid",
      (d) => (byId(d.tables, "orders").columns.product_id.default = "abc"),
    ],
    [
      "a date default that is not ISO",
      (d) => (createOrder(d).input.when = { type: "datetime", default: "tomorrow" }),
    ],
    [
      "an input enum default out of its values",
      (d) => (createOrder(d).input.kind = { type: "enum", values: ["a"], default: "b" }),
    ],
    ["a default below its minimum", (d) => (byId(d.tables, "orders").columns.quantity.default = 0)],
    [
      "a default longer than its maximum",
      (d) => (createOrder(d).input.note = { type: "string", max: 2, default: "abc" }),
    ],
    // No value would fit: the route would refuse every request.
    [
      "a minimum above the maximum",
      (d) => (createOrder(d).input.note = { type: "string", min: 10, max: 5 }),
    ],
    [
      "a column whose minimum is above its maximum",
      (d) => (byId(d.tables, "orders").columns.quantity = { type: "int", min: 10, max: 5 }),
    ],
    [
      "an enum default out of its values",
      (d) => (byId(d.tables, "orders").columns.status.default = "nope"),
    ],
    [
      "a required column empty by default",
      (d) => (byId(d.tables, "orders").columns.quantity.default = null),
    ],
  ])("refuses %s", (_name, change) => {
    expect(issuesAfter(change).map((issue) => issue.code)).toContain("invalid_document");
  });

  it("says which document and where", () => {
    const [issue] = issuesAfter((d) => (byId(d.tables, "orders").columns.quantity.type = "x"));

    expect(issue?.document).toBe("data/orders");
    expect(issue?.path).toContain("columns.quantity");
  });

  // What the editor shows: the setting at fault and why, not "Invalid input" on the whole value.
  it.each<[string, (docs: Docs) => void, string, string, string]>([
    [
      "a malformed ref",
      (d) => (createOrder(d).response = { ref: "order..id" }),
      "workflows/create-order",
      "response.ref",
      "Expected a path such as order.id",
    ],
    [
      "a malformed ref deep in an object",
      (d) => (stepOf(fulfillOrder(d), "reserve").set.stock = { nested: { ref: "Bad Ref" } }),
      "workflows/fulfill-order",
      "steps.0.steps.0.set.stock.nested.ref",
      "Expected a path such as order.id",
    ],
    [
      "a malformed ref in an array",
      (d) => (stepOf(shipOrder(d), "label").body.invoice = [{ ref: "order..id" }]),
      "workflows/ship-order",
      "steps.1.steps.0.body.invoice.0.ref",
      "Expected a path such as order.id",
    ],
    [
      "a ref next to another key",
      (d) => (createOrder(d).response = { ref: "order", x: 1 }),
      "workflows/create-order",
      "response",
      'Unrecognized key: "x"',
    ],
    [
      "a ref that is not text",
      (d) => (createOrder(d).response = { ref: 1 }),
      "workflows/create-order",
      "response",
      "Malformed ref or expr",
    ],
    [
      "a ref that is not text deep in an array",
      (d) => (stepOf(shipOrder(d), "label").body.invoice = [{ ref: 1 }]),
      "workflows/ship-order",
      "steps.1.steps.0.body.invoice.0",
      "Malformed ref or expr",
    ],
    [
      "a ref that is not text deep in a set",
      (d) => (stepOf(fulfillOrder(d), "reserve").set.stock = { nested: { ref: 1 } }),
      "workflows/fulfill-order",
      "steps.0.steps.0.set.stock.nested",
      "Malformed ref or expr",
    ],
    // The generator would read the first as an equality with an object, the others as one
    // operator, dropping the rest.
    [
      "two comparisons on one column",
      (d) => (stepOf(fulfillOrder(d), "reserve").where.stock = { gte: 1, lte: 10 }),
      "workflows/fulfill-order",
      "steps.0.steps.0.where.stock",
      "One comparison alone: gte, gt, lte, lt or ne",
    ],
    [
      "a decrement next to another key",
      (d) =>
        (stepOf(fulfillOrder(d), "reserve").set.stock = {
          decrement: { ref: "input.quantity" },
          typo: 1,
        }),
      "workflows/fulfill-order",
      "steps.0.steps.0.set.stock",
      'Unrecognized key: "typo"',
    ],
  ])("says what is wrong with %s, and where", (_name, change, document, path, message) => {
    expect(issuesAfter(change)).toContainEqual({
      document,
      path,
      code: "invalid_document",
      message,
    });
  });

  // The author wrote no ref: the editor must not tell them it is malformed.
  it.each<[string, (docs: Docs) => void, string, string]>([
    [
      "an if without its cond",
      (d) => delete stepOf(createOrder(d), "check_stock").cond,
      "workflows/create-order",
      "steps.1.cond",
    ],
    [
      "a loop without its items",
      (d) => delete stepOf(shipOrder(d), "survey").items,
      "workflows/ship-order",
      "steps.2.items",
    ],
    [
      "a request without its url",
      (d) => delete stepOf(shipOrder(d), "label").url,
      "workflows/ship-order",
      "steps.1.steps.0.url",
    ],
  ])("does not call %s a malformed ref", (_name, change, document, path) => {
    const issue = issuesAfter(change).find(
      (found) => found.document === document && found.path === path,
    );

    expect(issue?.code).toBe("invalid_document");
    expect(issue?.message).not.toBe("Malformed ref or expr");
  });

  it("refuses an increment and a decrement of one column at once", () => {
    const issues = issuesAfter(
      (d) => (stepOf(fulfillOrder(d), "reserve").set.stock = { increment: 1, decrement: 2 }),
    );

    expect(issues.map((issue) => [issue.code, issue.path])).toContainEqual([
      "invalid_document",
      "steps.0.steps.0.set.stock",
    ]);
  });
});

describe("the apps of a project", () => {
  const billing = (modules?: string[], port = 3001) => ({
    id: "billing",
    version: 1,
    type: "api",
    ...(modules && { modules }),
    port,
  });
  it("serves everything from one app, which lists nothing", () => {
    const docs = boutique();

    expect(docs.apps).toEqual([{ id: "api", version: 1, type: "api" }]);
    expect(servingApp(docs.apps, "orders/shipping").id).toBe("api");
    expect(servingApp(docs.apps, undefined).id).toBe("api");
  });

  it("gives an app the modules it lists, with their sub-modules", () => {
    const docs = boutique();
    docs.apps.push(billing(["orders"]));

    expect(validateDefinition(docs)).toEqual([]);
    expect(servingApp(docs.apps, "orders").id).toBe("billing");
    expect(servingApp(docs.apps, "orders/shipping").id).toBe("billing");
    // The rest, and the root, go to the app that lists nothing.
    expect(servingApp(docs.apps, "catalog").id).toBe("api");
    expect(servingApp(docs.apps, "ordersx").id).toBe("api");
    expect(servingApp(docs.apps, undefined).id).toBe("api");
  });

  it("gives a sub-module to the app that lists it, before the one that lists its parent", () => {
    const docs = boutique();
    docs.apps.push(billing(["orders"]), { ...billing(["orders/shipping"], 3002), id: "shipping" });

    expect(validateDefinition(docs)).toEqual([]);
    expect(servingApp(docs.apps, "orders/shipping").id).toBe("shipping");
    expect(servingApp(docs.apps, "orders").id).toBe("billing");
    // Whatever the order of the apps: the main one need not be the first.
    const reversed = docs.apps.toReversed();
    expect(servingApp(reversed, "orders/shipping").id).toBe("shipping");
    expect(servingApp(reversed, "catalog").id).toBe("api");
    expect(servingApp(reversed, undefined).id).toBe("api");
  });

  it.each<[string, (docs: Docs) => void, string, string]>([
    ["no app", (d) => (d.apps = []), "no_main_app", "apps"],
    ["no app that lists nothing", (d) => (d.apps[0].modules = ["orders"]), "no_main_app", "apps"],
    ["two apps that list nothing", (d) => d.apps.push(billing()), "two_main_apps", "apps/billing"],
    [
      "a module in two apps",
      (d) => d.apps.push(billing(["catalog"]), { ...billing(["catalog"], 3002), id: "shop" }),
      "module_in_two_apps",
      "apps/shop",
    ],
    [
      "a module listed twice by one app",
      (d) => d.apps.push(billing(["billing", "billing"])),
      "module_in_two_apps",
      "apps/billing",
    ],
    [
      "a module no document is in",
      (d) => d.apps.push(billing(["invoices"])),
      "unknown_module",
      "apps/billing",
    ],
    [
      "a parent module only part of a name contains",
      (d) => d.apps.push(billing(["order"])),
      "unknown_module",
      "apps/billing",
    ],
    [
      "two apps on one port",
      (d) => d.apps.push(billing(["billing"], 3000)),
      "same_port",
      "apps/billing",
    ],
    [
      "two apps with one id",
      (d) => d.apps.push({ ...billing(["billing"]), id: "api" }),
      "duplicate_id",
      "apps/api",
    ],
    [
      "two workflows of one app on one route",
      (d) => d.workflows.push({ ...createOrder(d), id: "create-order-again" }),
      "same_route",
      "workflows/create-order-again",
    ],
    [
      "two workflows of one app on one route, written differently",
      (d) =>
        d.workflows.push({
          ...createOrder(d),
          id: "create-order-again",
          trigger: { type: "http", method: "POST", path: "/Orders/" },
        }),
      "same_route",
      "workflows/create-order-again",
    ],
    [
      "two workflows of one app on one route, with other parameter names",
      (d) =>
        d.workflows.push(
          {
            ...createOrder(d),
            id: "by-product",
            trigger: { type: "http", method: "GET", path: "/orders/:product_id" },
          },
          {
            ...createOrder(d),
            id: "by-quantity",
            trigger: { type: "http", method: "GET", path: "/orders/:quantity" },
          },
        ),
      "same_route",
      "workflows/by-quantity",
    ],
  ])("refuses %s", (_name, change, code, document) => {
    const issues = issuesAfter(change);

    expect(issues.map((issue) => [issue.code, issue.document])).toContainEqual([code, document]);
  });

  it("says that an app lists a module twice, not that another app serves it", () => {
    const issues = issuesAfter((d) => d.apps.push(billing(["billing", "billing"])));

    expect(issues).toContainEqual({
      document: "apps/billing",
      path: "modules.1",
      code: "module_in_two_apps",
      message: "billing is listed twice",
    });
  });

  it("lets two apps answer one route", () => {
    const issues = issuesAfter((d) => {
      d.apps.push(billing(["billing"]));
      d.workflows.push({ ...createOrder(d), id: "create-order-again", module: "billing" });
    });

    expect(issues).toEqual([]);
  });

  it("finds a parent module from the modules of its children", () => {
    const issues = issuesAfter((d) => {
      for (const document of [...d.tables, ...d.events, ...d.workflows, ...d.blocks]) {
        if (document.module === "orders") {
          document.module = "orders/desk";
        }
      }
      d.apps.push(billing(["orders"]));
    });

    // No document is in `orders` itself, only in its sub-modules.
    expect(issues).toEqual([]);
  });
});

describe("what a definition refers to", () => {
  it.each<[string, (docs: Docs) => void, string]>([
    [
      "two tables with one id",
      (d) => d.tables.push({ ...byId(d.tables, "orders") }),
      "duplicate_id",
    ],
    ["two workflows with one id", (d) => d.workflows.push({ ...createOrder(d) }), "duplicate_id"],
    [
      "two events with one id",
      (d) => d.events.push({ ...byId(d.events, "order.created") }),
      "duplicate_id",
    ],
    [
      "two blocks with one id",
      (d) => d.blocks.push({ ...byId(d.blocks, "send-invoice") }),
      "duplicate_id",
    ],
    [
      "two steps with one id",
      (d) => (stepOf(createOrder(d), "refuse").id = "product"),
      "duplicate_id",
    ],
    [
      "a step named after a keyword",
      (d) => (stepOf(createOrder(d), "product").id = "class"),
      "reserved_name",
    ],
    ["a step named input", (d) => (stepOf(createOrder(d), "refuse").id = "input"), "reserved_name"],
    // Its class has run, and imports sleep: a method or a variable would hide them.
    ["a step named run", (d) => (stepOf(createOrder(d), "refuse").id = "run"), "reserved_name"],
    ["a step named sleep", (d) => (stepOf(createOrder(d), "refuse").id = "sleep"), "reserved_name"],
    [
      "a loop variable named ctx",
      (d) => (stepOf(shipOrder(d), "survey").as = "ctx"),
      "reserved_name",
    ],
    ...["and", "eq", "gt", "gte", "lt", "lte", "ne", "sql", "z"].map(
      (name): [string, (docs: Docs) => void, string] => [
        `a step named ${name}, which the generated code calls`,
        (d) => (stepOf(createOrder(d), "refuse").id = name),
        "reserved_name",
      ],
    ),
    [
      "a loop variable named eq",
      (d) => (stepOf(shipOrder(d), "survey").as = "eq"),
      "reserved_name",
    ],
    [
      "a reference from a column that is not a uuid",
      (d) => (byId(d.tables, "orders").columns.quantity.references = "products"),
      "reference_not_uuid",
    ],
    [
      "a path parameter the input does not declare",
      (d) => (createOrder(d).trigger.path = "/orders/:shop"),
      "unknown_path_param",
    ],
    [
      "a column named id",
      (d) => (byId(d.tables, "orders").columns.id = { type: "uuid" }),
      "reserved_name",
    ],
    [
      "a column named created_at",
      (d) => (byId(d.tables, "orders").columns.created_at = { type: "datetime" }),
      "reserved_name",
    ],
    [
      "an update of no table",
      (d) => (stepOf(fulfillOrder(d), "reserve").table = "nope"),
      "unknown_table",
    ],
    [
      "a table used and not defined",
      (d) => (stepOf(createOrder(d), "product").table = "nope"),
      "unknown_table",
    ],
    [
      "a reference to no table",
      (d) => (byId(d.tables, "orders").columns.product_id.references = "nope"),
      "unknown_table",
    ],
    [
      "an unknown column in where",
      (d) => (stepOf(createOrder(d), "product").where = { nope: 1 }),
      "unknown_column",
    ],
    [
      "an unknown column in values",
      (d) => (stepOf(createOrder(d), "order").values.nope = 1),
      "unknown_column",
    ],
    [
      "an unknown column in set",
      (d) => (stepOf(fulfillOrder(d), "reserve").set.nope = 1),
      "unknown_column",
    ],
    [
      "setting the id of a row",
      (d) => (stepOf(fulfillOrder(d), "reserve").set.id = "x"),
      "unknown_column",
    ],
    [
      "a required column left out",
      (d) => delete stepOf(createOrder(d), "order").values.quantity,
      "missing_field",
    ],
    ["a trigger on no event", (d) => (fulfillOrder(d).trigger.event = "nope"), "unknown_event"],
    [
      "an emission of no event",
      (d) => (stepOf(createOrder(d), "announce").event = "nope"),
      "unknown_event",
    ],
    [
      "a wait for no event",
      (d) => (stepOf(shipOrder(d), "delivered").event = "nope"),
      "unknown_event",
    ],
    [
      "a wait that matches a field its event does not have",
      (d) => (stepOf(shipOrder(d), "delivered").match.nope = { ref: "input.order_id" }),
      "unknown_field",
    ],
    [
      "a path parameter named after what every object has",
      (d) => (createOrder(d).trigger.path = "/orders/:constructor"),
      "unknown_path_param",
    ],
    [
      "a payload without its field constructor",
      (d) => (byId(d.events, "order.created").payload.constructor = { type: "string" }),
      "missing_field",
    ],
    [
      "a payload with an unknown field",
      (d) => (stepOf(createOrder(d), "announce").payload.nope = 1),
      "unknown_field",
    ],
    [
      "a payload without a field",
      (d) => delete stepOf(createOrder(d), "announce").payload.quantity,
      "missing_field",
    ],
    [
      "a block that does not exist",
      (d) => (stepOf(shipOrder(d), "invoice").block = "nope"),
      "unknown_block",
    ],
    [
      "a block input with an unknown field",
      (d) => (stepOf(shipOrder(d), "invoice").input.nope = 1),
      "unknown_field",
    ],
    [
      "a block input without a field",
      (d) => delete stepOf(shipOrder(d), "invoice").input.email,
      "missing_field",
    ],
  ])("refuses %s", (_name, change, code) => {
    expect(issuesAfter(change).map((issue) => issue.code)).toContain(code);
  });
});

describe("a reference to a value", () => {
  it.each<[string, (docs: Docs) => void]>([
    ["to a step that does not exist", (d) => (createOrder(d).response = { ref: "nope.id" })],
    ["inside an undo", (d) => (stepOf(shipOrder(d), "cancel_label").url = { ref: "nope.id" })],
    [
      "inside a column that holds no json",
      (d) => (createOrder(d).response = { ref: "order.quantity.deep" }),
    ],
    [
      "in the value of a skip",
      (d) => (stepOf(shipOrder(d), "ask").on_failure.value = { ref: "nope" }),
    ],
    [
      "in the value of a skip, to its own step",
      (d) => (stepOf(shipOrder(d), "ask").on_failure.value = { ref: "ask.status" }),
    ],
    [
      "in the value of a skip, to a step of its transaction",
      (d) =>
        (stepOf(createOrder(d), "save").on_failure = {
          action: "skip",
          value: { ref: "order.id" },
        }),
    ],
    [
      "in a payload field named ref",
      (d) => (stepOf(createOrder(d), "announce").payload.ref = { ref: "nope" }),
    ],
    [
      "next to a payload field named expr",
      (d) => {
        const { payload } = stepOf(createOrder(d), "announce");
        payload.expr = "x";
        payload.order_id = { ref: "nope.id" };
      },
    ],
    [
      "inside a block output that holds no object",
      (d) => (stepOf(shipOrder(d), "label").body.invoice = { ref: "invoice.invoice_url.deep" }),
    ],
    ["in the response", (d) => (createOrder(d).response = { ref: "nope" })],
    [
      "to a step that comes later",
      (d) => (stepOf(createOrder(d), "product").where.id = { ref: "order.id" }),
    ],
    ["to itself", (d) => (stepOf(createOrder(d), "product").where.id = { ref: "product.id" })],
    ["to a step in the branch of an if", (d) => (createOrder(d).response = { ref: "refuse" })],
    [
      "to a step of a loop, after it",
      (d) =>
        shipOrder(d).steps.push({
          id: "after",
          op: "fail",
          status: 500,
          message: { ref: "ask.status" },
        }),
    ],
    [
      "to a loop variable, after the loop",
      (d) =>
        shipOrder(d).steps.push({
          id: "after",
          op: "fail",
          status: 500,
          message: { ref: "round" },
        }),
    ],
    [
      "in the set of an update",
      (d) => (stepOf(fulfillOrder(d), "reserve").set.stock = { decrement: { ref: "nope" } }),
    ],
    [
      "in the values of an insert",
      (d) => (stepOf(createOrder(d), "order").values.quantity = { ref: "nope" }),
    ],
    [
      "in the match of a wait",
      (d) => (stepOf(shipOrder(d), "delivered").match.order_id = { ref: "nope" }),
    ],
    [
      "in the message of a failure",
      (d) => (stepOf(createOrder(d), "refuse").message = { ref: "nope" }),
    ],
    [
      "to a step of a try, from its catch",
      (d) => (stepOf(shipOrder(d), "warn").payload.order_id = { ref: "label.status" }),
    ],
    [
      "to an undo of another step",
      (d) => (shipOrder(d).steps[0].input.email = { ref: "cancel_label.status" }),
    ],
    ["to a step with no output", (d) => (createOrder(d).response = { ref: "check_stock" })],
    [
      "to an input field that does not exist",
      (d) => (createOrder(d).response = { ref: "input.nope" }),
    ],
    ["to a column that does not exist", (d) => (createOrder(d).response = { ref: "order.nope" })],
    [
      "to a payload field that does not exist",
      (d) => (stepOf(fulfillOrder(d), "set_status").where.id = { ref: "input.nope" }),
    ],
    [
      "to a field a block does not return",
      (d) => (stepOf(shipOrder(d), "label").body.invoice = { ref: "invoice.nope" }),
    ],
    [
      "to a field an update does not return",
      (d) => (stepOf(fulfillOrder(d), "set_status").where.id = { ref: "reserve.nope" }),
    ],
    [
      "to a field a wait does not give",
      (d) => (stepOf(shipOrder(d), "late").cond = { ref: "delivered.nope" }),
    ],
    [
      "to a field of a code block that it does not declare",
      (d) => (stepOf(shipOrder(d), "survey").items = { ref: "invoice.nope" }),
    ],
    [
      "nested in an object",
      (d) => (stepOf(shipOrder(d), "label").body.nested = { deep: [{ ref: "nope" }] }),
    ],
  ])("is refused %s", (_name, change) => {
    expect(issuesAfter(change).map((issue) => issue.code)).toContain("unknown_reference");
  });

  it.each<[string, (docs: Docs) => void]>([
    ["to the id of a row", (d) => (createOrder(d).response = { ref: "order.id" })],
    ["to the date of a row", (d) => (createOrder(d).response = { ref: "order.created_at" })],
    [
      "inside a json field",
      (d) => (stepOf(shipOrder(d), "cancel_label").url = { ref: "label.body.deep.id" }),
    ],
    [
      "inside a json column",
      (d) => {
        byId(d.tables, "products").columns.meta = { type: "json", optional: true };
        createOrder(d).response = { ref: "product.meta.deep.id" };
      },
    ],
    ["inside an expression, left to tsc", (d) => (createOrder(d).response = { expr: "nope.id" })],
    [
      "to a step of a transaction, after it",
      (d) => (createOrder(d).response = { ref: "order.quantity" }),
    ],
    [
      "to what a step before its try gave, from its catch",
      (d) => (stepOf(shipOrder(d), "warn").payload.order_id = { ref: "invoice.invoice_url" }),
    ],
    [
      "to its own step, from an undo",
      (d) => (stepOf(shipOrder(d), "cancel_label").url = { ref: "label.body.url" }),
    ],
    [
      "to a step, from a nested branch",
      (d) => (stepOf(createOrder(d), "refuse").message = { ref: "product.name" }),
    ],
    [
      "to a loop variable, in the loop",
      (d) => (stepOf(shipOrder(d), "ask").body.round = { ref: "round" }),
    ],
    [
      "inside a block output that holds an object, an array, or does not say",
      (d) => {
        const { properties } = byId(d.blocks, "send-invoice").output;
        properties.meta = { type: "object" };
        properties.extra = {};
        properties.lines = { type: "array" };
        stepOf(shipOrder(d), "label").body.invoice = [
          { ref: "invoice.meta.deep" },
          { ref: "invoice.extra.deep" },
          { ref: "invoice.lines.0" },
        ];
      },
    ],
  ])("is accepted %s", (_name, change) => {
    expect(issuesAfter(change)).toEqual([]);
  });
});

describe("where an operation may go", () => {
  const sleep = { id: "nap", op: "sleep", duration: "1s" };
  const wait = { id: "pause", op: "wait_for", event: "order.delivered", timeout: "1s" };

  it.each<[string, (docs: Docs) => void, string]>([
    ["a sleep in a request", (d) => createOrder(d).steps.push(sleep), "needs_durable"],
    ["a wait in a request", (d) => createOrder(d).steps.push(wait), "needs_durable"],
    [
      "a sleep nested in a request",
      (d) => stepOf(createOrder(d), "check_stock").then.push(sleep),
      "needs_durable",
    ],
    [
      "a rollback outside a catch",
      (d) => createOrder(d).steps.push({ id: "undo_all", op: "rollback" }),
      "rollback_outside_catch",
    ],
    [
      "a rollback in the steps of a try",
      (d) => stepOf(shipOrder(d), "shipping").steps.push({ id: "undo_all", op: "rollback" }),
      "rollback_outside_catch",
    ],
    [
      "a rollback in a finally",
      (d) => stepOf(shipOrder(d), "shipping").finally.push({ id: "undo_all", op: "rollback" }),
      "rollback_outside_catch",
    ],
    [
      "a call out of a transaction",
      (d) =>
        stepOf(createOrder(d), "save").steps.push({
          id: "call",
          op: "http.request",
          method: "GET",
          url: "https://x.example",
        }),
      "not_in_transaction",
    ],
    [
      "a sleep in a transaction",
      (d) => stepOf(fulfillOrder(d), "fulfil").steps.push(sleep),
      "not_in_transaction",
    ],
    [
      "a transaction in a transaction",
      (d) =>
        stepOf(createOrder(d), "save").steps.push({ id: "inner", op: "transaction", steps: [] }),
      "not_in_transaction",
    ],
    [
      "a retry inside a transaction",
      (d) => (stepOf(createOrder(d), "order").retry = { attempts: 2 }),
      "options_in_transaction",
    ],
    [
      "an undo inside a transaction",
      (d) => (stepOf(createOrder(d), "order").undo = { steps: [] }),
      "options_in_transaction",
    ],
    [
      "a skip inside a transaction",
      (d) => (stepOf(createOrder(d), "order").on_failure = { action: "skip", value: null }),
      "options_in_transaction",
    ],
    [
      "a response of a durable workflow",
      (d) => (fulfillOrder(d).response = { ref: "input" }),
      "response_not_http",
    ],
    [
      "an input on an event trigger",
      (d) => (fulfillOrder(d).input = { n: { type: "int" } }),
      "input_on_event",
    ],
  ])("refuses %s", (_name, change, code) => {
    expect(issuesAfter(change).map((issue) => issue.code)).toContain(code);
  });

  it("accepts a rollback in an if of a catch", () => {
    const issues = issuesAfter((d) => {
      stepOf(shipOrder(d), "shipping").catch = [
        { id: "maybe", op: "if", cond: true, then: [{ id: "undo_all", op: "rollback" }] },
      ];
    });

    expect(issues).toEqual([]);
  });

  it("accepts a sleep in a durable workflow, and an if in a transaction", () => {
    const issues = issuesAfter((d) => {
      fulfillOrder(d).steps.push({ ...sleep });
      stepOf(fulfillOrder(d), "fulfil").steps.push({
        id: "guard",
        op: "if",
        cond: true,
        then: [{ id: "stop", op: "fail", status: 409 }],
      });
    });

    expect(issues).toEqual([]);
  });
});
