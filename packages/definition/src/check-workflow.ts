import type { Block, Event, Table, Workflow } from "./documents";
import type { Fields } from "./fields";
import type { Step } from "./steps";
import { visitRefs } from "./values";

export type Report = (path: string, code: string, message: string) => void;

export interface Catalog {
  tables: Map<string, Table>;
  events: Map<string, Event>;
  blocks: Map<string, Block>;
}

/** Fields a name gives access to, and whether a path may go deeper in each; or anything at all. */
type Shape = Map<string, boolean> | "open";
type Scope = Map<string, Shape>;

interface Place {
  path: string;
  scope: Scope;
  inTransaction: boolean;
  inCatch: boolean;
}

const RESERVED = new Set(
  (
    "input ctx await break case catch class const continue debugger default delete do else enum " +
    "export extends false finally for function if implements import in instanceof interface let " +
    "new null package private protected public return static super switch this throw true try " +
    "typeof var void while with yield"
  ).split(" "),
);

export function isReserved(name: string) {
  return RESERVED.has(name);
}

/**
 * What the generated code calls by these names: a variable would hide it. Its class has `run`, `db`
 * and a constructor, and its steps are methods named by their ids (ADR 0023).
 */
const USED_BY_GENERATED_CODE = new Set(
  (
    "and eq gt gte lt lte ne sql z undefined " + "step sleep emit group rollback run db constructor"
  ).split(" "),
);

/** Steps and loop variables become variables of the generated code. */
function isReservedVariable(name: string) {
  return isReserved(name) || USED_BY_GENERATED_CODE.has(name);
}

/** The column rows have without declaring them. */
export const AUTOMATIC_COLUMNS = ["id", "created_at"];

const ALLOWED_IN_TRANSACTION = new Set([
  "db.get",
  "db.insert",
  "db.update",
  "emit",
  "code",
  "custom",
  "if",
  "fail",
]);

function shapeOfFields(fields: Fields): Shape {
  return new Map(Object.entries(fields).map(([name, field]) => [name, field.type === "json"]));
}

function rowShape(table: Table): Shape {
  const shape = new Map(AUTOMATIC_COLUMNS.map((name) => [name, false]));
  for (const [name, column] of Object.entries(table.columns)) {
    shape.set(name, column.type === "json");
  }
  return shape;
}

/** What a block returns: a path goes deeper where its JSON Schema holds more, or does not say. */
function blockShape(block: Block): Shape {
  return new Map(
    Object.entries(block.output.properties).map(([name, schema]) => {
      const type = (schema as { type?: unknown } | null)?.type;
      return [name, typeof type !== "string" || type === "object" || type === "array"];
    }),
  );
}

/** Checks one workflow against the rest of the definition. */
export function checkWorkflow(workflow: Workflow, catalog: Catalog, report: Report) {
  const seen = new Set<string>();
  const durable = workflow.trigger.type !== "http";

  function reference(path: string, scope: Scope, where: string) {
    const [name, field, ...rest] = path.split(".") as [string, ...string[]];
    const shape = scope.get(name);
    if (shape === undefined) {
      report(where, "unknown_reference", `Nothing named ${name} is available here`);
      return;
    }
    if (field === undefined || shape === "open") {
      return;
    }
    const open = shape.get(field);
    if (open === undefined || (rest.length > 0 && !open)) {
      report(where, "unknown_reference", `${name} has no ${[field, ...rest].join(".")}`);
    }
  }

  function references(value: unknown, scope: Scope, where: string) {
    visitRefs(value, (path) => reference(path, scope, where));
  }

  /** Settings: their keys name fields or columns, so their values are visited one by one. */
  function settings(record: Record<string, unknown> | undefined, scope: Scope, where: string) {
    for (const [key, value] of Object.entries(record ?? {})) {
      references(value, scope, `${where}.${key}`);
    }
  }

  /** The table of a `db.*` step, if it exists. */
  function tableOf(name: string, path: string) {
    const table = catalog.tables.get(name);
    if (!table) {
      report(`${path}.table`, "unknown_table", `Unknown table: ${name}`);
    }
    return table;
  }

  function columns(table: Table, names: string[], allowed: string[], path: string) {
    for (const name of names) {
      if (!allowed.includes(name)) {
        report(
          `${path}.${name}`,
          "unknown_column",
          `${table.id} has no column ${name} to use here`,
        );
      }
    }
  }

  function known(names: string[], allowed: Set<string>, what: string, path: string) {
    for (const name of names) {
      if (!allowed.has(name)) {
        report(`${path}.${name}`, "unknown_field", `${what} has no field ${name}`);
      }
    }
  }

  function required(names: string[], given: Record<string, unknown>, what: string, path: string) {
    for (const name of names) {
      if (!Object.hasOwn(given, name)) {
        report(`${path}.${name}`, "missing_field", `${what} needs ${name}`);
      }
    }
  }

  function requiredFields(fields: Fields) {
    return Object.entries(fields)
      .filter(([, field]) => !field.optional && field.default === undefined)
      .map(([name]) => name);
  }

  function eventOf(name: string, path: string) {
    const event = catalog.events.get(name);
    if (!event) {
      report(path, "unknown_event", `Unknown event: ${name}`);
    }
    return event;
  }

  /** The block of a `custom` step, if it exists. */
  function blockOf(name: string, path: string) {
    const block = catalog.blocks.get(name);
    if (!block) {
      report(path, "unknown_block", `Unknown block: ${name}`);
    }
    return block;
  }

  function steps(list: Step[], place: Place, key: string) {
    list.forEach((item, index) => step(item, { ...place, path: `${place.path}${key}.${index}` }));
  }

  /** Steps of a branch: what they define is not available after it. */
  function branch(list: Step[] | undefined, place: Place, key: string, inCatch = place.inCatch) {
    if (list) {
      steps(list, { ...place, scope: new Map(place.scope), inCatch }, key);
    }
  }

  function declareStep(item: Step, path: string) {
    if (seen.has(item.id)) {
      report(`${path}.id`, "duplicate_id", `The id ${item.id} is used twice in this workflow`);
    }
    seen.add(item.id);
    if (isReservedVariable(item.id)) {
      report(`${path}.id`, "reserved_name", `${item.id} cannot name a step`);
    }
  }

  function placement(item: Step, place: Place) {
    const { path, inTransaction } = place;
    if (inTransaction && !ALLOWED_IN_TRANSACTION.has(item.op)) {
      report(path, "not_in_transaction", `${item.op} cannot run in a transaction`);
    }
    if (inTransaction && ("retry" in item || "on_failure" in item || "undo" in item)) {
      report(path, "options_in_transaction", "Set these on the transaction, not on what is in it");
    }
    if (!durable && (item.op === "sleep" || item.op === "wait_for")) {
      report(path, "needs_durable", `A request cannot wait: ${item.op} needs another trigger`);
    }
    if (item.op === "rollback" && !place.inCatch) {
      report(path, "rollback_outside_catch", "A rollback belongs in a catch");
    }
  }

  /** What the step gives to those after it. Nothing, for a step that gives no value. */
  function outcome(item: Step): Shape | undefined {
    switch (item.op) {
      case "db.get":
      case "db.insert": {
        const table = catalog.tables.get(item.table);
        return table && rowShape(table);
      }
      case "db.update":
        return new Map([["count", false]]);
      case "http.request":
        return new Map([
          ["status", false],
          ["body", true],
        ]);
      case "code":
        return item.output ? shapeOfFields(item.output) : undefined;
      case "custom": {
        const block = catalog.blocks.get(item.block);
        return block && blockShape(block);
      }
      case "wait_for": {
        const event = catalog.events.get(item.event);
        return event && shapeOfFields(event.payload);
      }
      default:
        return undefined;
    }
  }

  function database(item: Step & { table: string }, place: Place) {
    const { path, scope } = place;
    const table = tableOf(item.table, path);
    if ("where" in item) {
      settings(item.where, scope, `${path}.where`);
      if (table) {
        const allowed = [...AUTOMATIC_COLUMNS, ...Object.keys(table.columns)];
        columns(table, Object.keys(item.where), allowed, `${path}.where`);
      }
    }
    if ("set" in item) {
      settings(item.set, scope, `${path}.set`);
      if (table) {
        columns(table, Object.keys(item.set), Object.keys(table.columns), `${path}.set`);
      }
    }
    if ("values" in item) {
      settings(item.values, scope, `${path}.values`);
      if (table) {
        columns(table, Object.keys(item.values), Object.keys(table.columns), `${path}.values`);
        required(requiredFields(table.columns), item.values, table.id, `${path}.values`);
      }
    }
  }

  function step(item: Step, place: Place) {
    const { path, scope } = place;
    declareStep(item, path);
    placement(item, place);
    if ("on_failure" in item && item.on_failure?.action === "skip") {
      // The value stands in for the failed step: neither the step nor what it holds exists yet.
      references(item.on_failure.value, scope, `${path}.on_failure.value`);
    }

    switch (item.op) {
      case "db.get":
      case "db.insert":
      case "db.update":
        database(item, place);
        break;
      case "http.request":
        references(item.url, scope, `${path}.url`);
        settings(item.headers, scope, `${path}.headers`);
        references(item.body, scope, `${path}.body`);
        break;
      case "emit": {
        settings(item.payload, scope, `${path}.payload`);
        const event = eventOf(item.event, `${path}.event`);
        if (event) {
          const given = Object.keys(item.payload);
          known(given, new Set(Object.keys(event.payload)), event.id, `${path}.payload`);
          required(requiredFields(event.payload), item.payload, event.id, `${path}.payload`);
        }
        break;
      }
      case "wait_for": {
        settings(item.match, scope, `${path}.match`);
        const event = eventOf(item.event, `${path}.event`);
        if (event && item.match) {
          const allowed = new Set(Object.keys(event.payload));
          known(Object.keys(item.match), allowed, event.id, `${path}.match`);
        }
        break;
      }
      case "custom": {
        settings(item.input, scope, `${path}.input`);
        const block = blockOf(item.block, `${path}.block`);
        if (block) {
          const allowed = new Set(Object.keys(block.input.properties));
          known(Object.keys(item.input), allowed, block.id, `${path}.input`);
          required(block.input.required ?? [], item.input, block.id, `${path}.input`);
        }
        break;
      }
      case "fail":
        references(item.message, scope, `${path}.message`);
        break;
      case "if":
        references(item.cond, scope, `${path}.cond`);
        branch(item.then, place, ".then");
        branch(item.else, place, ".else");
        break;
      case "loop": {
        references(item.items, scope, `${path}.items`);
        if (isReservedVariable(item.as)) {
          report(`${path}.as`, "reserved_name", `${item.as} cannot name a loop variable`);
        }
        const inner = new Map(scope).set(item.as, "open");
        steps(item.steps, { ...place, scope: inner }, ".steps");
        break;
      }
      case "try":
        branch(item.steps, place, ".steps", false);
        branch(item.catch, place, ".catch", true);
        branch(item.finally, place, ".finally", false);
        break;
      case "transaction":
        if (!place.inTransaction) {
          // In the same scope: what it writes is there for the steps after it.
          steps(item.steps, { ...place, inTransaction: true }, ".steps");
        }
        break;
      default:
        break;
    }

    const shape = outcome(item);
    if (shape) {
      scope.set(item.id, shape);
    }
    if ("undo" in item && item.undo) {
      branch(item.undo.steps, place, ".undo.steps");
    }
  }

  const inputFields = () => {
    if (workflow.trigger.type === "http") {
      for (const [, name] of workflow.trigger.path.matchAll(/:(\w+)/g)) {
        if (!workflow.input || !Object.hasOwn(workflow.input, name!)) {
          report("trigger.path", "unknown_path_param", `The input has no field ${name}`);
        }
      }
      return workflow.input ?? {};
    }
    if (workflow.input) {
      report("input", "input_on_event", "The input of this workflow is the payload of its event");
    }
    return eventOf(workflow.trigger.event, "trigger.event")?.payload ?? {};
  };

  const scope: Scope = new Map([["input", shapeOfFields(inputFields())]]);
  steps(workflow.steps, { path: "", scope, inTransaction: false, inCatch: false }, "steps");

  if (workflow.response !== undefined) {
    if (durable) {
      report("response", "response_not_http", "Only a workflow run in a request has a response");
    }
    references(workflow.response, scope, "response");
  }
}
