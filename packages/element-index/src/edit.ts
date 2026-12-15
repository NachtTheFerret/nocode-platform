import { replaceCode, replaceMethod } from "./edit-code";
import { editDatabase, setColumn } from "./edit-database";
import { syncDeclared } from "./edit-declared";
import { editField, type FieldEdit } from "./edit-fields";
import { insertPart } from "./edit-insert";
import { editSetting } from "./edit-options";
import { writePasses } from "./edit-pass";
import { removePart } from "./edit-remove";
import { renamePart } from "./edit-rename";
import { editRule, type RuleEdit } from "./edit-rules";
import { constrainedField, constrainField, type FieldConstraintsEdit } from "./edit-schema";
import { editTable, type TableEdit } from "./edit-table";
import { editValue } from "./edit-values";
import { editWorkflowSetting } from "./edit-workflow";
import { Refusal, Writer } from "./edit-writer";
import type { KnownElement } from "./resolve";
import { parseErrors, sourceOf } from "./syntax";
import type { DbConnective, DbOperator, Reference } from "./types";

// What the editor changes in a workflow, written as small changes of its text where the index
// says each part is (ADR 0019, revised 2026-11-25): the rest of the file stays as it is written.
// The code a change writes is already formatted, with the indentation of the place it goes.
// The writer (edit-writer.ts) reads the file once; each kind of edit has its file: the settings
// (edit-options.ts), the values (edit-values.ts), renaming (edit-rename.ts), removal
// (edit-remove.ts), insertion (edit-insert.ts), the settings of the workflow itself
// (edit-workflow.ts), the code of a block of code (edit-code.ts), the steps that read or write the
// database (edit-database.ts), with the names (edit-names.ts) and the imports (edit-imports.ts)
// they check.

/** A change of the text, as CodeMirror takes it: the range it replaces, in the text as it was. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** What an edit gives: the changes, or why it cannot be made, in French. */
export type EditResult = { changes: TextChange[] } | { refused: string };

/** An element another file declares: the name the file imports it by, and where from. */
export type Imported = Required<Reference>;

/** A part the editor adds. */
export type NewPart =
  | { kind: "step"; name: string; does: "code" }
  | { kind: "step"; name: string; does: "http"; method: string; url: string }
  /**
   * A step that reads, inserts or updates a row of `table` (F-tiroirs-donnees), in Drizzle as the
   * generator writes it: a read takes the first row, kept in a variable of the step's name; an
   * insert takes the defaults; an update changes nothing yet. Its drawer gives the rest.
   */
  | { kind: "step"; name: string; does: "read" | "insert" | "update"; table: Imported }
  /**
   * A step that reads rows of `table`, a hundred at most, kept in a variable of the step's name;
   * or one that deletes rows (J16), starting with a condition on the column `key` that holds no
   * row (`inArray(t.id, [])`): it deletes none before its drawer changes it.
   */
  | { kind: "step"; name: string; does: "list"; table: Imported }
  | { kind: "step"; name: string; does: "delete"; table: Imported; key?: string }
  /**
   * A step that counts the rows of `table`, or adds up its `column` (J16), as a number kept in a
   * variable of the step's name: 0 when no row is there. Its drawer gives the conditions.
   */
  | { kind: "step"; name: string; does: "count"; table: Imported }
  | { kind: "step"; name: string; does: "sum"; table: Imported; column: string }
  /**
   * A call to a step of a function of the project (`await this.invoices.send();`, ADR 0023): the
   * function's class, the field of the workflow's class that holds it, and the step's method. A
   * field typed with that class is called when the class has one; `field` is injected by its
   * constructor else. The call gives nothing yet: its drawer gives the inputs.
   */
  | { kind: "call"; function: Imported; field: string; method: string }
  | { kind: "sleep"; key: string; duration: string }
  | { kind: "wait"; key: string; event: Imported; timeout?: string }
  | { kind: "emit"; event: Imported }
  | { kind: "fail"; status: number; message: string }
  | { kind: "group"; key: string }
  /** `condition` is code: one expression, refused otherwise. */
  | { kind: "if"; condition: string }
  | { kind: "try" }
  /** `over` is code: one expression, refused otherwise. */
  | { kind: "for"; item: string; over: string };

/**
 * Where a new part goes: after a part, first in a block (`run`, or a part that holds others), or
 * last in `run`, before the return or the failure (`throw`) it ends with. Nothing goes after a
 * part that ends its block (a return, a failure), nor after the step that undoes another
 * (`undo`, as in {@link PartAt}): those are refused. A branch names a block of a try (`try`,
 * `catch`, `finally`) or of an if (`then`, `else`); one the part does not have is refused.
 */
export type PartPlace =
  | { after: number; undo?: true }
  | { first: "run" }
  | { last: "run" }
  | { first: number; branch?: "try" | "catch" | "finally" | "then" | "else" };

/**
 * A part, named by where it starts (`at.from` in its outline). With `undo`, the step that undoes
 * the step starting there, which the reader gives the same place: its settings are those of its
 * own `@Step`, and renaming it renames its method and the `undo: "…"` that names it. It is
 * neither removed nor followed by a new part here: the code view does that.
 */
export interface PartAt {
  at: number;
  undo?: true;
}

/** An edit of a part of a workflow: its settings, its name, its removal, or a new part. */
export type Edit =
  | ({ kind: "attempts"; attempts: number | undefined } & PartAt)
  | ({ kind: "backoff"; backoff: string | undefined } & PartAt)
  /**
   * What the run goes on with when the step fails for good, as code (one expression, refused
   * otherwise); undefined: the run stops.
   */
  | ({ kind: "on-failure"; skipWith: string | undefined } & PartAt)
  | ({ kind: "duration"; duration: string } & PartAt)
  | ({ kind: "timeout"; timeout: string | undefined } & PartAt)
  /**
   * The status and the message of a failure: only what is given is written, the other stays as
   * the code has it (a template, a variable, or nothing). Refused when neither is given.
   */
  | ({ kind: "failure"; status?: number; message?: string } & PartAt)
  | ({ kind: "scope"; scope: "block" | "run" } & PartAt)
  | ({ kind: "remove" } & PartAt)
  /**
   * The name of a part: the method of a step written as one (its calls and what names it as an
   * undo with it), or the key of a step written in place, a group, a sleep or a wait.
   */
  | ({ kind: "rename"; name: string } & PartAt)
  /**
   * The code of a block of code, as its drawer shows it (`blockCode`): written in its place, its
   * lines at the indentation of the block (edit-code.ts).
   */
  | ({ kind: "code"; code: string } & PartAt)
  /**
   * The code of a step written as a method, as its drawer shows it (`methodCode`): the statements
   * of its body, at their indentation (edit-code.ts).
   */
  | ({ kind: "method"; code: string } & PartAt)
  | { kind: "insert"; place: PartPlace; part: NewPart }
  /** The constraints of a field of a zod schema, as the popover « Contraintes · champ » sets them. */
  | ({ kind: "constraints" } & FieldConstraintsEdit)
  /** A field of a zod schema added, renamed, retyped, made a list or optional, or taken off. */
  | FieldEdit
  /** A rule in code of a field, or of a schema on all its fields: its check, its message. */
  | RuleEdit
  /** A column of a table added, made optional or required, or taken off (J3). */
  | TableEdit
  | ValueEdit
  | DatabaseEdit
  | WorkflowEdit;

/**
 * An edit of the settings of a workflow (V2-workflow-reglages), the workflow named by its place
 * among those of its file, from 0: its name; its documentation in Markdown (written as a string,
 * or a template on several lines; empty, it goes; refused in `defineWorkflow`, whose type takes
 * none); whether a run that fails undoes what its steps did (yes, the engine's default, says
 * nothing in the code); the event that starts it, with its input, which must be the old event's
 * schema, there and in the types of the file built on it (refused when another workflow of the
 * file, or other code of it, reads the old event or what the file builds on it, or when this
 * workflow reads the old event beside its schema). Not its route: in a generated app, `route`
 * only describes the workflow to the admin API, and the controller of its module serves it.
 */
export type WorkflowEdit =
  | { kind: "workflow-name"; workflow: number; name: string }
  | { kind: "workflow-description"; workflow: number; description: string }
  | { kind: "workflow-rollback"; workflow: number; rollbackOnFailure: boolean }
  /**
   * Whether its runs go one at a time (ADR 0031): all of them (`true`), by a field of its input, by
   * its path, or together (`false`, which says nothing in the code).
   */
  | { kind: "workflow-one-at-a-time"; workflow: number; oneAtATime: boolean | string }
  | { kind: "workflow-event"; workflow: number; event: Imported }
  /**
   * An event its code emits or waits for, added to what its decorator declares (K21), after those
   * there. Refused when the list is written otherwise than as one of events.
   */
  | { kind: "workflow-declares"; workflow: number; field: "emits" | "waits"; event: string };

/**
 * A value as the editor gives it (V3-valeur): a reference to a name the code has where the value
 * goes (`input.order_id`, `label.body.id`), refused when it has none of that name; a fixed value,
 * written as a literal; or an expression, refused when it is not one.
 */
export type ValueInput =
  | { reference: string }
  | { fixed: string | number | boolean | null }
  | { expression: string };

/**
 * What a field belongs to: what an emission sends, what a wait matches, an HTTP request, the
 * columns a database step writes.
 */
export type FieldsIn = "payload" | "match" | "headers" | "body" | "values";

/** An edit of the values of a part, made in edit-values.ts. */
export type ValueEdit =
  /** The condition of an if. */
  | ({ kind: "condition"; value: ValueInput } & PartAt)
  /**
   * A field of what an emission sends, of what a wait matches, of the headers or the body of an
   * HTTP step: set, added when it is not there (with its object), or taken off (`value`
   * undefined; the object goes with its last field, but what an emission sends stays `{}`).
   * Or a column an insert or an update writes (`values`, made in edit-database.ts): an insert's
   * last one taken off leaves `{}`, every column with its default; an update keeps its last one.
   */
  | ({ kind: "field"; in: FieldsIn; name: string; value: ValueInput | undefined } & PartAt)
  /**
   * What an emission sends, what a wait matches or the headers of an HTTP step, whole, as one
   * value: the « JSON » side of the drawer (V2-organigramme), for what fields cannot say, a nested
   * object, a reference. `null` takes it off; what an emission sends then stays `{}`. The body of a
   * request is written whole by `request`, with its other options.
   */
  | ({ kind: "whole"; in: "payload" | "match" | "headers"; value: ValueInput | null } & PartAt)
  /**
   * The method, the address or the whole body of an HTTP step: only what is given is written. The
   * body as one value is the « JSON » side of the drawer (V2-organigramme): an object the fields
   * cannot say, nested, or another value; `null` takes it off.
   */
  | ({
      kind: "request";
      method?: string;
      url?: ValueInput;
      body?: ValueInput | null;
    } & PartAt)
  /**
   * What the call of a step written as a method gives one of its inputs, by its place among them
   * (`index`): set, or given when the call leaves it out but gives every input before it.
   */
  | ({ kind: "argument"; index: number; value: ValueInput } & PartAt);

/**
 * A condition of a database step: `eq(ordersTable.id, orderId)`, a column of its table. `isNull`
 * and `isNotNull` take no value, and every other comparison one: `ilike` (« contient ») a text, or
 * a name or an expression; `inArray` (« est dans ») a list, or a name that holds one.
 */
export interface DbConditionInput {
  column: string;
  operator: DbOperator;
  value?: ValueInput;
}

/**
 * An edit of a step that reads or writes the database (a read, an update), made in
 * edit-database.ts. Its columns are not checked here: the file does not say them.
 */
export type DatabaseEdit =
  /**
   * A condition of its `where`, by its place among them (in the group `group`, when given): set,
   * added after the last (`index` is their count), or taken off (`condition` undefined). A group
   * goes with its last condition; a new one (`group` is the count of the conditions) starts with
   * its first, and holds them together the other way (`or` among `and`). An update and a delete
   * keep a condition: without one, they would change or delete every row of their table.
   */
  | ({
      kind: "where";
      index: number;
      group?: number;
      condition: DbConditionInput | undefined;
    } & PartAt)
  /** How the conditions of its `where`, or of one of its groups, hold together: `and`, `or`. */
  | ({ kind: "connective"; group?: number; connective: DbConnective } & PartAt)
  /**
   * Its table (F-tiroirs-donnees): every read of the old one in its query (`from`, `insert` or
   * `update`, its columns in the conditions, the values, what it returns) names the new one,
   * imported, and the old import goes when nothing reads it any more. Given `columns`, the new
   * table's, the change is refused when the query reads or writes a column it does not have;
   * `name` is the table's own name, for that refusal.
   */
  | ({
      kind: "table";
      table: Imported;
      name?: string;
      columns?: readonly string[];
    } & PartAt)
  /**
   * What it does when no row comes back (a read finds none, an update changes none): the run
   * fails with this status and message, only what is given written (a status is needed to add
   * it); or it goes on (`fail` undefined).
   */
  | ({ kind: "no-row"; fail: { status?: number; message?: string } | undefined } & PartAt)
  /**
   * The columns a read keeps of its row (F-tiroirs-donnees), in their order, each under its own
   * name: `select({ id: ordersTable.id })`; all of them (`select()`) when undefined. A read keeps
   * one at least.
   */
  | ({ kind: "kept"; columns: readonly string[] | undefined } & PartAt)
  /** How many rows a read of rows gives at most (`limit(…)`, J16): all of them when undefined. */
  | ({ kind: "limit"; limit: number | undefined } & PartAt)
  /** The column a total adds up (`sum(t.quantity)`, J16). */
  | ({ kind: "summed"; column: string } & PartAt);

/** An edit of a setting of a part, made in edit-options.ts. */
export type SettingEdit = Exclude<
  Edit,
  | { kind: "remove" | "rename" | "code" | "method" | "insert" }
  | ValueEdit
  | DatabaseEdit
  | WorkflowEdit
>;

const BREAKS_CODE = "Cette modification casserait le code : faites-la dans la vue Code.";

/** The text once its changes are made. */
export function applyChanges(text: string, changes: readonly TextChange[]) {
  let result = text;
  for (const change of [...changes].toSorted((a, b) => b.from - a.from || b.to - a.to)) {
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  return result;
}

/** Makes an edit with the writer of the text, or throws why it cannot. */
function make(writer: Writer, edit: Edit) {
  switch (edit.kind) {
    case "remove":
      removePart(writer, edit.at, edit.undo);
      break;
    case "rename":
      renamePart(writer, edit.at, edit.undo, edit.name);
      break;
    case "code":
      replaceCode(writer, edit.at, edit.code);
      break;
    case "method":
      replaceMethod(writer, edit.at, edit.undo, edit.code);
      break;
    case "insert":
      insertPart(writer, edit.place, edit.part);
      break;
    case "field":
      if (edit.in === "values") setColumn(writer, edit);
      else editValue(writer, edit);
      break;
    case "condition":
    case "whole":
    case "request":
    case "argument":
      editValue(writer, edit);
      break;
    case "where":
    case "connective":
    case "no-row":
    case "table":
    case "kept":
    case "limit":
    case "summed":
      editDatabase(writer, edit);
      break;
    case "workflow-name":
    case "workflow-description":
    case "workflow-rollback":
    case "workflow-one-at-a-time":
    case "workflow-event":
    case "workflow-declares":
      editWorkflowSetting(writer, edit);
      break;
    case "constraints":
      constrainField(writer, edit);
      break;
    case "field-add":
    case "field-add-in":
    case "field-name":
    case "field-type":
    case "field-array":
    case "field-optional":
    case "field-describe":
    case "field-remove":
      editField(writer, edit);
      break;
    case "rule-add":
    case "rule-check":
    case "rule-message":
    case "rule-remove":
      editRule(writer, edit);
      break;
    case "column-add":
    case "column-optional":
    case "column-remove":
    case "column-constraints":
    case "column-unique":
    case "column-default":
      editTable(writer, edit);
      break;
    default:
      editSetting(writer, edit);
  }
}

/** The edits that may change what a workflow's steps emit or wait for. */
const CHANGES_STEPS = new Set<Edit["kind"]>(["insert", "remove", "code", "method"]);

/**
 * Edits a part of a workflow in the text of its file (ADR 0019, revised): the changes to make, or
 * why it cannot be made. The text must be the one the outline was read in. An edit of its steps
 * keeps what its decorator says it emits and waits for in step with them (`syncDeclared`), the
 * events named with `elements`, the index of the branch; never at the cost of the edit itself.
 */
export function editWorkflow(
  path: string,
  text: string,
  edit: Edit,
  elements: readonly KnownElement[] = [],
): EditResult {
  try {
    const writer = new Writer(path, text);
    make(writer, edit);
    writePasses(writer);
    const made = guarded(text, writer.changes, writer.source);
    if ("refused" in made || !CHANGES_STEPS.has(edit.kind)) return made;
    const own = writer.changes.length;
    try {
      syncDeclared(writer, applyChanges(text, made.changes), elements);
    } catch (error) {
      // A declaration it cannot write leaves it as it is: the index warns of the gap.
      if (!(error instanceof Refusal)) console.error(error);
      return made;
    }
    if (writer.changes.length === own) return made;
    const synced = guarded(text, writer.changes, writer.source);
    return "refused" in synced ? made : synced;
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    // A mistake of the writer: better no edit than a broken file, or an editor left waiting.
    console.error(error);
    return { refused: "Cette modification ne peut pas se faire ici : faites-la dans la vue Code." };
  }
}

/** The changes, and the zod of the field they give; or why it cannot be written, in French. */
export type FieldEditResult = { changes: TextChange[]; code: string } | { refused: string };

/**
 * Writes the constraints of a field of a zod schema in the text of its file (G3), as
 * {@link editWorkflow} does, and gives the field's zod after them: what the popover shows.
 */
export function editFieldConstraints(
  path: string,
  text: string,
  edit: FieldConstraintsEdit,
): FieldEditResult {
  const result = editWorkflow(path, text, { kind: "constraints", ...edit });
  if ("refused" in result) return result;
  const grown = result.changes.reduce(
    (sum, change) => sum + change.insert.length - (change.to - change.from),
    0,
  );
  // The field as it was before this edit: changed since it was read, as long as it says now.
  const { node } = constrainedField(sourceOf(text), edit);
  const before = node ? node.to - node.from : edit.code.length;
  const after = applyChanges(text, result.changes);
  return { ...result, code: after.slice(edit.at, edit.at + before + grown) };
}

/**
 * The name a new part gives: the method of a step, the key of a sleep, a wait or a group, the item
 * of a loop, the field that holds the function a call calls.
 */
function nameOf(part: NewPart): string | undefined {
  switch (part.kind) {
    case "step":
      return part.name;
    case "call":
      return part.field;
    case "sleep":
    case "wait":
    case "group":
      return part.key;
    case "for":
      return part.item;
    default:
      return undefined;
  }
}

function named(part: NewPart, name: string): NewPart {
  switch (part.kind) {
    case "step":
      return { ...part, name };
    case "call":
      return { ...part, field: name };
    case "sleep":
    case "wait":
    case "group":
      return { ...part, key: name };
    case "for":
      return { ...part, item: name };
    default:
      return part;
  }
}

/** The numbers tried after a name: `callHttp2` up to this one. */
const LAST_NUMBER = 99;

/**
 * A new part with the first of its names that is free where it goes, as the writer checks it: its
 * own name, or that name numbered from 2 (`callHttp2`). The editor gives a new part a name of its
 * own instead of asking one (P7 of the big test). A part with no name, or refused for something
 * else than its name, comes back as it is: adding it says why.
 */
export function freeNamed(path: string, text: string, place: PartPlace, part: NewPart): NewPart {
  const name = nameOf(part);
  if (name === undefined) return part;
  const fits = (candidate: string) =>
    !(
      "refused" in editWorkflow(path, text, { kind: "insert", place, part: named(part, candidate) })
    );
  if (fits(name)) return part;
  // A name no code is written with: refused even so, it is the place or the rest of the part.
  if (!fits(`${name}$free`)) return part;
  for (let number = 2; number <= LAST_NUMBER; number++) {
    if (fits(`${name}${number}`)) return named(part, `${name}${number}`);
  }
  return part;
}

/**
 * The changes of an edit, two insertions at one place made one; refused when they overlap or
 * leave the text with more nodes the parser cannot read than it had.
 */
export function guarded(
  text: string,
  changes: readonly TextChange[],
  source = sourceOf(text),
): EditResult {
  const merged = mergeAt(changes);
  if (!merged || parseErrors(sourceOf(applyChanges(text, merged))) > parseErrors(source)) {
    return { refused: BREAKS_CODE };
  }
  return { changes: merged };
}

/** Two insertions at one place become one, in the order they were made; none when some overlap. */
function mergeAt(changes: readonly TextChange[]): TextChange[] | undefined {
  const merged: TextChange[] = [];
  for (const change of changes) {
    const atSamePlace = merged.find(
      (other) =>
        other.from === change.from && other.to === change.from && change.to === change.from,
    );
    if (atSamePlace) atSamePlace.insert += change.insert;
    else merged.push({ ...change });
  }
  const sorted = merged.toSorted((a, b) => a.from - b.from || a.to - b.to);
  const overlap = sorted.some((change, index) => {
    const next = sorted[index + 1];
    return next !== undefined && next.from < change.to;
  });
  return overlap ? undefined : sorted;
}
