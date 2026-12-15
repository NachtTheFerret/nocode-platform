import type { IndexedRoute } from "./routes";
/** Where something is in its file: offsets, and lines from 1. */
import { type Said } from "./say";
import type { ColumnConstraints, TableCheck } from "./table-checks";

export interface Location {
  from: number;
  to: number;
  line: number;
  endLine: number;
}

/** A name imported or declared in a file: where to find what it stands for. */
export interface Reference {
  /** The name in the file that uses it. */
  local: string;
  /** The module it is imported from, as written (`#src/orders/order-created.event`); none if declared here. */
  from?: string;
}

export type Trigger =
  | { type: "http"; method?: string; path?: string }
  | { type: "event"; event?: string; reference?: Reference }
  | { type: "manual" }
  | { type: "unknown" };

/** An option of a part the reader reads as a literal. */
export type CodeOption = "attempts" | "backoff" | "duration" | "timeout" | "status" | "message";

/**
 * The options of a part present in its code in another form than the literal the reader reads
 * (a constant, a number of milliseconds, a template, a variable): their source text, as written.
 * An option the code does not give is absent here too.
 */
export type AsCode = Partial<Record<CodeOption, string>>;

/**
 * A value the code gives, as the editor shows it (V3-valeur): a reference to a name the code
 * has (`input.order_id`, `label.body.id`), a fixed value (a string, a number, a boolean, `null`),
 * or any other expression. `code` is its text, as written.
 */
export type Value =
  | { kind: "reference"; code: string }
  | { kind: "fixed"; code: string; fixed: string | number | boolean | null }
  | { kind: "expression"; code: string };

/**
 * A name a value can refer to at a place: the input of `run`, a parameter of the function the
 * place is in, the result of a step, an event waited for, the item of a loop, or another variable.
 */
export interface ScopeName {
  name: string;
  /** `module`: a name the file imports or declares at its top level, known to all of it. */
  origin: "input" | "parameter" | "step" | "wait" | "loop" | "variable" | "module";
  /** Its type, when the code writes it: `Input`, `string`. */
  type?: string;
  /**
   * The whole input of `run` (`run(input)`), not a name taken out of it (`run({ order_id })`):
   * its fields are `input.<field>`.
   */
  whole?: true;
  /**
   * Not in scope there yet: what `run` has at the call of the step, or its input when it takes
   * none. A value that reads it has it passed (J13 of the test of 2026-12-13): a parameter of the
   * step's method and an argument of its call, the input added to `run`.
   */
  passed?: true;
}

/** A property of an object the code writes as it is: `order_id: input.order_id`. */
export interface ValueField {
  name: string;
  value: Value;
}

/**
 * The values of an object literal, each read as a {@link Value}; `code` instead, when it is not
 * written as an object of plain properties (a variable, a spread, a method): the code view
 * changes it.
 */
export type Fields = { fields: ValueField[] } | { code: string };

/** What an HTTP step sends: `httpRequest({ method, url, headers, body })`. */
export interface HttpRequest {
  /** Where the call is: its values read the names there ({@link ScopeName}). */
  at: Location;
  /**
   * Its options as written, when they are not an object of properties (`httpRequest(options)`):
   * the code view changes them, and nothing else here is given.
   */
  code?: string;
  method?: string;
  /** The method as written, when it is not a string the reader reads (a variable). */
  methodCode?: string;
  url?: Value;
  headers?: Fields;
  body?: Fields | { value: Value };
}

/** An argument of a call to a step written as a method, under the parameter it fills. */
export interface StepInput {
  /**
   * The parameter as the method writes it (`orderId`, `{ id, total }`); none for a step of a
   * function, whose method is in its own file, or past the parameters of the method.
   */
  name?: string;
  /** Its type, when the method writes it: `string`. */
  type?: string;
  /** What the call gives it; none for a parameter the call leaves out. */
  value?: Value;
}

/**
 * What a call gives a step written as a method, argument by argument; its arguments as written
 * when they are not one per parameter (a spread, a rest parameter): the code view changes them.
 */
export type StepInputs = { values: StepInput[] } | { code: string };

/**
 * A comparison of a database step, as Drizzle names it: `eq` is `=`, `gte` is `≥`. `ilike` is
 * « contient », read only as a pattern `%…%`: the text it looks for is its value. `inArray` is
 * « est dans » a list; `isNull` is « est vide » and `isNotNull` « n'est pas vide », with no value.
 */
export type DbOperator =
  | "eq"
  | "ne"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "ilike"
  | "inArray"
  | "isNull"
  | "isNotNull";

/**
 * `eq(ordersTable.id, orderId)`: a column of the table of the step, compared with a value; none
 * for `isNull(ordersTable.shipped_at)` and `isNotNull`.
 */
export interface DbCondition {
  column: string;
  operator: DbOperator;
  value?: Value;
}

/** How conditions hold together: all of them (`and`), or one at least (`or`). */
export type DbConnective = "and" | "or";

/** `or(eq(…), eq(…))` among the conditions of a `where`: conditions in parentheses. */
export interface DbConditionGroup {
  connective: DbConnective;
  conditions: DbCondition[];
}

/**
 * The conditions of a `where`: one alone, or those of the `and(…)` or `or(…)` it is, each a
 * condition or a group of conditions (one level of parentheses).
 */
export interface DbWhere {
  connective: DbConnective;
  conditions: (DbCondition | DbConditionGroup)[];
}

/**
 * What a step written as a method does in the database, when its body is one query in the form
 * the generator writes (plain Drizzle, ADR 0023): read one row, read rows (`list`), insert one,
 * update rows, or delete them.
 */
export interface DbOperation {
  operation: "read" | "list" | "count" | "sum" | "insert" | "update" | "delete";
  /** Where the query is (`this.db.select()…`): its values read the names of the method there. */
  at: Location;
  /** The table, as the file names it: `ordersTable`, imported from `@repo/db`. */
  table: Reference;
  /** Its name in the database, once the project names the table: `orders`. */
  tableName?: string;
  /**
   * All but an insert: what a row must hold, none without a `where` (`and`, then); its code when
   * written otherwise (`sql`, `like`, parentheses in parentheses): the code view changes it.
   */
  where?: DbWhere | { code: string };
  /** Insert and update: the columns it writes, `.values({ … })` or `.set({ … })`. */
  values?: Fields;
  /**
   * A read, of a row or of rows: the columns of each row it gives, each under its own name
   * (`select({ id: t.id })`); none for all of them (`select()`). Its code when written otherwise
   * (a column under another name, `sql`): the code view changes it.
   */
  kept?: string[] | { code: string };
  /**
   * A write with `returning`: the columns of each row it gives back, each under its own name
   * (`returning({ id: t.id })`); `all` for all of them (`returning()`); its code when written
   * otherwise. Absent when the write gives nothing back.
   */
  returned?: "all" | string[] | { code: string };
  /** A read of rows: how many it gives at most (`limit(100)`); none for all of them. */
  limit?: number;
  /** A read of rows: the order of its rows, as code (`desc(t.created_at)`); none for any. */
  order?: { code: string };
  /** A total: the column of the table it adds up (`sum(t.total_cents).mapWith(Number)`). */
  summed?: string;
  /**
   * A read, an update or a delete: the run fails when no row comes back (none read, changed or deleted), its
   * status and its message as a failure has them (`if (!row) throw new WorkflowError(…)`, right
   * after the query).
   */
  noRow?: { status?: number; message?: string; asCode?: AsCode };
}

/**
 * What a step written as a method does, statement by statement (P11 of the big test): the forms
 * the reader knows, the rest as code. The engine journals and replays the step whole: an action
 * has no status of its own in a run.
 */
export type StepAction = {
  /** Its statements: a query and its check after it, or statements of code one after the other. */
  at: Location;
} &
  /** A query of the subset, with what it does when no row comes back (`noRow`). */
  (
    | { kind: "database"; database: DbOperation }
    /** `POST https://carrier.example/labels`, and what it sends. */
    | { kind: "http"; detail?: string; request: HttpRequest }
    /** An event given by its definition is a reference until the project names it. */
    | { kind: "emit"; event?: string; reference?: Reference }
    /** What the step returns, when the value only reads names. */
    | { kind: "return"; value: string }
    /** Statements one after the other that the reader does not know. */
    | { kind: "code" }
  );

/**
 * What a workflow does, in the order of its code: its calls to the engine (each with its key),
 * its conditions, loops, failures and answer, and the rest as code. It is written as plain code:
 * steps as methods `@Step`, the rest imported (ADR 0023).
 */
export type OutlineNode =
  | KeyedNode
  /** An event given by its definition is a reference until the project names it. */
  | {
      kind: "emit";
      at: Location;
      event?: string;
      reference?: Reference;
      /** What it sends: `emit(event, { order_id: input.order_id })`. */
      payload?: Fields;
    }
  | { kind: "rollback"; at: Location; scope: "block" | "run" }
  /**
   * An ordinary `try` has no key: the keys of its steps are those of the place it is in, and a
   * `group` around it names them.
   */
  | {
      kind: "try";
      at: Location;
      try: OutlineNode[];
      catch: OutlineNode[];
      finally: OutlineNode[];
    }
  | {
      kind: "if";
      at: Location;
      condition: string;
      /** The condition as a value, for the editor. */
      test?: Value;
      /**
       * Whether the condition calls a step or the engine, even a call read as code (a step with a
       * dynamic key). The writer refuses to change such a condition, which would take the call
       * away: the editor shows it read only.
       */
      calls?: true;
      checks: OutlineNode[];
      whenTrue: OutlineNode[];
      whenFalse: OutlineNode[];
    }
  /**
   * A loop: over a list (`for…of`, `for…in`: `over`), or while a condition holds (a `for` with
   * its three parts, `while`, `do…while`: `while`, and `over` empty).
   */
  | { kind: "for"; at: Location; over: string; while?: string; body: OutlineNode[] }
  | { kind: "fail"; at: Location; status?: number; message?: string; asCode?: AsCode }
  /** `leaves`: the key of the group a return in its function leaves; the run goes on after it. */
  | { kind: "return"; at: Location; value: string; leaves?: string }
  | { kind: "code"; at: Location };

export type KeyedNode = {
  /** Its key in the call, as written: `label`. */
  key: string;
  /** With its scopes, as the journal has it: `shipping.try.label`; a loop's index is `*`. */
  fullKey: string;
  at: Location;
} & (
  | {
      kind: "step";
      /** What its function does, when the reader knows it. */
      does: "code" | "http" | "function" | "transaction";
      /** Where its method is, for a step written as a method. */
      method?: Location;
      /** A step of a function the class injects: `this.invoices.send(…)`, its key under its slug. */
      calls?: { field: string; method: string; reference: Reference };
      /** `POST https://carrier.example/labels`, or the function called. */
      detail?: string;
      attempts?: number;
      /** The delay before the second attempt, doubled after: `2s`. */
      backoff?: string;
      /** What the run goes on with when the step fails for good, as written: `null`. */
      skipWith?: string;
      /** What an HTTP step sends. */
      request?: HttpRequest;
      /**
       * What the call of a step written as a method gives it (`this.label(input.order_id)`); none
       * when it takes nothing, and for a step that undoes, which the engine calls.
       */
      inputs?: StepInputs;
      /** What a step written as a method does in the database, when it is one query. */
      database?: DbOperation;
      /**
       * What its method does, action by action, when it does more than one thing (a check after
       * a query counts as one); none when its row says it already: one call, one query, code.
       */
      actions?: StepAction[];
      /** What its function emits, inside it: a transaction's emissions leave with its writes. */
      emits?: string[];
      /** Events it emits given by their definition, until the project names them. */
      emitReferences?: Reference[];
      /** Its attempts and its backoff, when written otherwise. */
      asCode?: AsCode;
      undo: OutlineNode[];
    }
  | { kind: "sleep"; duration?: string; asCode?: AsCode }
  | {
      kind: "wait";
      event?: string;
      reference?: Reference;
      timeout?: string;
      /** What the event must hold to be the one: `match: { order_id: input.order_id }`. */
      match?: Fields;
      asCode?: AsCode;
    }
  /** `group(name, …)`: its name prefixes the keys of what it holds, and bounds `rollback()`. */
  | { kind: "group"; body: OutlineNode[] }
);

/** A setting of a workflow the reader reads as a literal. */
export type WorkflowCodeSetting = "name" | "description" | "rollbackOnFailure" | "oneAtATime";

/**
 * A write a workflow decides on from what it read of the same table before: two runs at the same
 * time would both make it (ADR 0031).
 */
export interface DecidedWrite {
  table: Reference;
  operation: "insert" | "update" | "delete";
  /** The query that writes. */
  at: Location;
  /**
   * Made because no row was found: the columns that row was looked for by. One that no two rows
   * share has the database refuse the second.
   */
  absentBy?: string[];
}

export interface IndexedWorkflow {
  kind: "workflow";
  path: string;
  at: Location;
  /**
   * How it is written: a class `@Workflow({ … })` (`decorator`), or `defineWorkflow({ … })`
   * (`define`), whose type takes no description: the writer refuses one there.
   */
  form: "decorator" | "define";
  /** The class, or the variable of `defineWorkflow`. */
  declaredAs?: string;
  slug?: string;
  name?: string;
  version: number;
  trigger: Trigger;
  /** In Markdown: a string, or a template with no `${}` (on several lines). */
  description?: string;
  /** Whether a run that fails undoes what its steps did; absent, the engine's default: yes. */
  rollbackOnFailure?: boolean;
  /**
   * Whether its runs go one at a time (ADR 0031): `true`, or by the value of a field of its input,
   * by its path (`equipmentId`, `order.id`); absent, or `false`, they go together.
   */
  oneAtATime?: boolean | string;
  /** Its writes that two runs at the same time would both decide on. */
  decidedWrites?: DecidedWrite[];
  /**
   * Its settings written in another form than the literal the reader reads (a constant, a
   * template with `${}`, an escape it does not read): their text, as written. One the code gives
   * as a whole property (see `inCodeOnly`) is that property's text (`rollbackOnFailure`,
   * `...defaults`, `[key]: false`).
   */
  asCode?: Partial<Record<WorkflowCodeSetting, string>>;
  /**
   * Of `asCode`, the settings the code gives as a whole property (a shorthand, a method, what a
   * spread or a computed key may give): the writer refuses to write over them, where a typed
   * value replaces a constant after its colon.
   */
  inCodeOnly?: WorkflowCodeSetting[];
  /**
   * For a workflow an event starts, `event` when its input is the schema of that event
   * (`input: orderPaidEvent.schema`; named by a string, the event is taken for the one whose
   * schema the input is) and, for a class, when its `run` takes that input typed on it: the
   * writer changes the event, and the input follows. A schema of its own, none, a spread or a
   * computed key after them that may give them, or a run typed by hand (an interface, `any`, a
   * type of another file), is left to the Code view, with its event.
   */
  inputOf?: "event";
  /**
   * Its input, when it is a schema of its own: a `z.object({ … })` written in its settings, or
   * in a constant of its file (`input: checkoutInput`). The schema of an event is that event's.
   */
  input?: SchemaShape;
  /** What it says it emits and waits for, in its decorator. */
  declared: {
    emits: string[];
    waits: string[];
    /** Those it names by their definition (`orderPaidEvent.name`), until the project names them. */
    emitReferences?: Reference[];
    waitReferences?: Reference[];
    /** The lists that hold something else, written in code: what they declare is not all known. */
    inCode?: ("emits" | "waits")[];
  };
  /** What its code emits and waits for. */
  emits: string[];
  waits: string[];
  outline: OutlineNode[];
  /**
   * The modules whose providers list its class, by the path of their file: what it can inject.
   * Only the project knows them; none for a file read alone.
   */
  modules?: string[];
}

export interface IndexedFunction {
  kind: "function";
  path: string;
  at: Location;
  declaredAs?: string;
  slug?: string;
  name?: string;
  /** Its methods `@Step`, in the order of its class: what a workflow that injects it calls. */
  steps: FunctionStep[];
  /** The modules whose providers list it: a workflow they provide too can inject it. */
  modules?: string[];
}

/** A step of a function: `send` in `this.invoices.send(order)`, under the key `invoices.send`. */
export interface FunctionStep {
  method: string;
  at: Location;
  /**
   * Its parameters, each as written (`orderId`, `{ id, total }`) with its type when it has one;
   * none when one is a rest parameter, which takes any number of arguments.
   */
  parameters?: StepParameter[];
}

export interface StepParameter {
  name: string;
  type?: string;
}

/**
 * A bound of a number (its value), of a text (its length) or of a list (how many elements it
 * holds): inclusive (`min(1)`, ≥ 1), or not (`gt(0)`, `positive()`, > 0).
 */
export interface Bound {
  value: number;
  exclusive?: true;
}

/**
 * A rule the code checks that no setting says: `.refine(isWorkday)`, a method the reader does not
 * read as a constraint (`.trim()`, `.nullable()`). Named by the function it is given, else by its
 * method.
 */
export interface CodeRule {
  name: string;
  /** As written, from its dot: `.refine(isWorkday, "Un jour ouvré")`. */
  code: string;
  /** Where it is, from its dot: what an edit of the rule names, with its code. */
  at: Location;
  /**
   * The check of a rule the popover changes (G3): the function of `.refine(check, message?)` or
   * `.superRefine(check)`, as written. Absent, the rule changes in the Code view only.
   */
  check?: string;
  /** The message of a `.refine`, written as a text. */
  message?: string;
  /** Its message written otherwise (`{ message, path }`, a constant), as written. */
  messageCode?: string;
}

/**
 * What a field holds (G3). `code` is a schema the reader does not read (a union, a literal, a
 * record, a schema of another file): its zod says what it is.
 */
export type FieldType = "text" | "number" | "boolean" | "date" | "enum" | "object" | "code";

/**
 * A field of a zod schema, read without running it (G3, the field tables): its type, whether it
 * is a list of them (`z.array(…)`, « Tableau ») or may be left out (`.optional()`), and its
 * constraints. The fields of an object follow it, each saying where it is (`parent`): flat, as a
 * table shows them, and as the API gives them, whose schema holds no recursion.
 */
export interface SchemaField {
  name: string;
  /** The object it is in, as a path: `items[]`, `address`, `items[].options`. */
  parent?: string;
  type: FieldType;
  /** A list of values of its type: the bounds of `items` count its elements. */
  array?: true;
  optional?: true;
  /** For a text: `email`, `url`, `uuid`, `date`, `datetime`, `ip`, or the zod name of another. */
  format?: string;
  /** A number's value, a text's length. */
  min?: Bound;
  max?: Bound;
  int?: true;
  multipleOf?: number;
  /** A text's regular expression, as written: `/^[A-Z]{3}$/`. */
  pattern?: string;
  /**
   * How many elements a list holds, and whether one may be there twice: `unique` is « Sans
   * doublon », `.refine((items) => new Set(items).size === items.length)` on a list of texts,
   * numbers, values or booleans.
   */
  items?: { min?: number; max?: number; unique?: true };
  /**
   * A date's bounds, each included, as `new Date("…")` gives them: `.min(new Date("2026-01-01"))`
   * is « Après », `.max(…)` « Avant ». A date (`2026-01-31`) or a moment with its offset.
   */
  after?: string;
  before?: string;
  /** The values of a list of values (`z.enum([…])`), when written as strings. */
  values?: string[];
  rules?: CodeRule[];
  /** Its value when it is left out: the code of `.default(…)`. */
  defaultCode?: string;
  /** Its documentation: the text of `.describe("…")`, the last one. */
  description?: string;
  /** Its documentation when the code gives it otherwise than as a text: `DOC` of `.describe(DOC)`. */
  descriptionCode?: string;
  /** Its zod, as written: `z.int().min(1).max(20)`. */
  code: string;
  at: Location;
}

/**
 * A schema written as `z.object({ … })`, of plain properties: its fields, and what it checks on
 * all of them (`.refine(…)` after the object, « Contraintes sur l'ensemble »).
 */
export interface SchemaShape {
  fields: SchemaField[];
  rules?: CodeRule[];
}

export interface IndexedEvent {
  kind: "event";
  path: string;
  at: Location;
  declaredAs?: string;
  name?: string;
  description?: string;
  fields: string[];
  /** Its schema read field by field; none when it is not written as a `z.object({ … })`. */
  schema?: SchemaShape;
}

export interface IndexedTable {
  kind: "table";
  path: string;
  at: Location;
  declaredAs?: string;
  name?: string;
  columns: TableColumn[];
  /** The checks of the table that are not a column's constraints the form writes: the code's. */
  checks?: TableCheck[];
}

/** The numbers given to the type of a column, as written. */
export interface ColumnSize {
  length?: number;
  precision?: number;
  scale?: number;
}

/**
 * A column of a table: the function it starts from (`uuid`, `text`, `timestamp`), the values a
 * text takes when it lists them (`text({ enum: ["paid", "sent"] })`, or a `pgEnum` of its file),
 * the `mode` it is given (`timestamp({ mode: "string" })`), and whether it holds a list of them
 * (`.array()`): what a value of it is. And what an insert must give it: nothing when the database
 * or Drizzle fills it (`filled`: a default, a generated value, a serial), a value when it is not
 * null and nothing fills it (`required`).
 */
export interface TableColumn {
  name: string;
  type: string;
  at: Location;
  values?: string[];
  mode?: string;
  /** What its type is held to: `varchar({ length: 8 })`, `numeric({ precision: 12, scale: 2 })`. */
  size?: ColumnSize;
  array?: true;
  required?: true;
  filled?: true;
  /** `.notNull()` written on it: a row cannot leave it empty (J3, its form). */
  notNull?: true;
  /** `.primaryKey()` written on it. */
  primaryKey?: true;
  /** The code given to `.default(…)`, as written: `"prévu"`, `false`. */
  default?: string;
  /** `.defaultNow()` written on it. */
  defaultNow?: true;
  /** What `.references(() => clientsTable.id)` points at: the variable of the table, its column. */
  references?: { table: string; column: string };
  /** `.unique()` written on it: no two rows hold the same value. */
  unique?: true;
  /** What the checks of its table the form writes say of it (J23): its bounds, its pattern… */
  constraints?: ColumnConstraints;
}

export type IndexedElement = IndexedWorkflow | IndexedFunction | IndexedEvent | IndexedTable;
export type ElementKind = IndexedElement["kind"];

/** A NestJS module: the classes it registers, for the workflows that are in none. */
export interface IndexedModule {
  path: string;
  at: Location;
  declaredAs?: string;
  providers: Reference[];
}

export interface Problem extends Said {
  severity: "error" | "warning";
  /** Stable, for the tests and the console: `duplicate-slug`. */
  code: string;
  path: string;
  at?: Location;
  /**
   * `breaking-without-version`: the commit whose code « Créer la version N » keeps, the newest
   * still compatible with where the version started.
   */
  since?: string;
  /** `breaking-without-version`: what changed, each to say in the language shown. */
  reasons?: Said[];
}

/** What one file holds. */
export interface IndexedFile {
  path: string;
  elements: IndexedElement[];
  /** A controller's routes, in the order Nest registers them; none in another file. */
  routes?: IndexedRoute[];
  modules: IndexedModule[];
  /** The names this file imports, and where from. */
  imports: Record<string, string>;
  problems: Problem[];
}

/** What a whole branch holds. */
export interface ProjectIndex {
  elements: IndexedElement[];
  problems: Problem[];
}
