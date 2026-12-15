import type { SyntaxNode } from "@lezer/common";

import type { WorkflowEdit } from "./edit";
import { declareEvent } from "./edit-declared";
import { swapImport } from "./edit-imports";
import { visibleNames } from "./edit-names";
import { setProperty } from "./edit-options";
import { quoted, refuse, type Writer, written } from "./edit-writer";
import { builtOn, schemaOf, typesOn } from "./event-schema";
import { resolveImport } from "./places";
import { givenBefore, importsOf, settingOf, startingEvent, type WorkflowIn } from "./read-file";
import { findAll, readsName, within } from "./syntax";
import type { WorkflowCodeSetting } from "./types";

// The settings of a workflow (maquette V2-workflow-reglages), in its `@Workflow({ … })` or the
// object `defineWorkflow` is given: its name, its documentation, whether a run that fails undoes
// what its steps did, the event that starts it. Its slug stays: the runs under way and the
// journal know the workflow by it. Its route too: in a generated app, the controller of its
// module serves it, and `route` only says it to the admin API.

const OTHER_WORKFLOW =
  "Un autre workflow de ce fichier lit aussi cet événement : changez-le dans la vue Code.";
const OTHER_BUILT =
  "Un autre workflow de ce fichier lit ce workflow, ou un type ou du code tirés du schéma de cet événement : changez l'événement dans la vue Code.";
const OTHER_CODE =
  "Du code de ce fichier hors de ce workflow lit aussi cet événement : changez-le dans la vue Code.";
const OWN_EVENT =
  "Ce workflow lit aussi l'ancien événement et son schéma : changez-le dans la vue Code.";
const TYPED_APART =
  "Le type que run donne à son entrée n'est pas tiré du schéma de son événement : changez l'événement dans la vue Code.";
const IN_CODE = "Ce réglage est écrit en code : changez-le dans la vue Code.";
const GIVEN_BEFORE =
  "Effacé, ce réglage viendrait de ce que le code écrit avant lui : changez-le dans la vue Code.";

/** Makes the edit of a setting of a workflow. */
export function editWorkflowSetting(writer: Writer, edit: WorkflowEdit) {
  const workflow = writer.workflows[edit.workflow];
  if (!workflow) refuse("Ce workflow n'est plus dans le fichier.");
  const settings = settingsOf(workflow);
  switch (edit.kind) {
    case "workflow-name": {
      const name = edit.name.trim();
      if (name === "" || /[\n\r]/.test(name)) refuse("Un workflow a un nom, sur une ligne.");
      setSetting(writer, settings, "name", quoted(name));
      return;
    }
    case "workflow-description": {
      // The engine's `defineWorkflow` takes no description: tsc would refuse the object.
      if (workflow.indexed.form === "define") {
        refuse(
          "Un workflow écrit avec defineWorkflow ne prend pas de documentation : écrivez-le en classe @Workflow dans la vue Code.",
        );
      }
      const text = edit.description.replace(/\r\n?/g, "\n").trimEnd();
      setSetting(writer, settings, "description", text === "" ? undefined : written(text));
      return;
    }
    case "workflow-rollback":
      // Undoing is what the engine does unless told otherwise: then the code says nothing, unless
      // what it writes before would then say no.
      setSetting(
        writer,
        settings,
        "rollbackOnFailure",
        edit.rollbackOnFailure ? undefined : "false",
        "true",
      );
      return;
    case "workflow-one-at-a-time": {
      const { oneAtATime } = edit;
      if (typeof oneAtATime === "string" && !/^[\w$-]+(?:\.[\w$-]+)*$/.test(oneAtATime)) {
        refuse("Un run à la fois se règle par le nom d'un champ de l'entrée.");
      }
      setSetting(
        writer,
        settings,
        "oneAtATime",
        oneAtATime === false ? undefined : oneAtATime === true ? "true" : quoted(oneAtATime),
        "false",
      );
      return;
    }
    case "workflow-event":
      setEvent(writer, workflow, settings, edit.event);
      return;
    case "workflow-declares":
      declareEvent(writer, workflow, edit.field, edit.event);
      return;
  }
}

/** Its settings always keep their slug: they never go with their last property. */
const keep = () => {};

/**
 * A setting written as a literal, or taken off. Refused when the code gives it otherwise than
 * as a value of its own (a shorthand, a spread or a computed key that may give it): the reader
 * has it in `inCodeOnly`, and the console shows it read only. Taken off, it would come from a
 * spread or a computed key written before it: `kept` is written instead, and without one, the
 * edit is refused.
 */
function setSetting(
  writer: Writer,
  settings: SyntaxNode,
  key: WorkflowCodeSetting,
  value: string | undefined,
  kept?: string,
) {
  const { source } = writer;
  if (settingOf(source, settings, key)?.name === "Property") refuse(IN_CODE);
  const given =
    value ?? (givenBefore(source, settings, key) ? (kept ?? refuse(GIVEN_BEFORE)) : undefined);
  setProperty(writer, settings, key, given, keep);
}

/**
 * The object of a workflow's settings: the one its decorator, or `defineWorkflow`, is given, as
 * the reader read it.
 */
function settingsOf(workflow: WorkflowIn): SyntaxNode {
  const { object } = workflow;
  if (object?.name !== "ObjectExpression") {
    refuse(
      "Les réglages de ce workflow ne sont pas écrits tels quels : modifiez-les dans la vue Code.",
    );
  }
  return object;
}

/**
 * The event that starts it: `trigger.event` names the new one (`newEvent.name`), and its input,
 * the old one's schema (`input: old.schema`), becomes the new one's, there and wherever this
 * workflow reads it, with the types of the file built on it (`z.output<typeof old.schema>`). An
 * input that is not the schema of the event is refused, and so is a `run` whose input is typed
 * otherwise than on it (a type written by hand, or of another file: tsc would not say it no
 * longer fits), and the change when another workflow of the file, or other code of it, reads the
 * old event, what the file builds on it or this workflow's class, when this workflow reads the old
 * event itself beside its schema, or when a variable of it named like the new event would take a
 * read of the schema. The new event is imported; the old one goes when nothing reads it any more.
 */
function setEvent(
  writer: Writer,
  workflow: WorkflowIn,
  settings: SyntaxNode,
  event: { local: string; from: string },
) {
  const { source } = writer;
  if (workflow.indexed.trigger.type !== "event")
    refuse("Ce workflow n'est pas lancé par un événement.");
  // `old.name`, or the name of the event as a string: the reader's test (`inputOf`).
  const starting = startingEvent(source, settings);
  if (!starting) {
    refuse("L'événement de ce workflow n'est pas écrit tel quel : modifiez-le dans la vue Code.");
  }
  // Its input is the schema of the event that starts it: a schema of its own stays as written.
  const { node: current, named, input: old } = starting;
  if (old === undefined) {
    refuse("L'entrée de ce workflow ne vient pas de son événement : changez-la dans la vue Code.");
  }
  // The reader's test (`inputOf`): a class's run takes its input typed on that schema;
  // `defineWorkflow` types its run on its input, which tsc checks.
  if (workflow.indexed.inputOf !== "event") refuse(TYPED_APART);
  checkNameOf(writer, workflow, event);
  if (named === event.local) return;
  const reads = old === event.local ? [] : schemaReads(writer, workflow, old);
  // `startingEvent` read the input after its colon, a value of its own: it is there (`?? current`
  // is for tsc only).
  checkOwnReads(writer, workflow, old, reads, [
    current,
    settingOf(source, settings, "input") ?? current,
  ]);
  // A variable of this workflow named like the new event, around a read of the old one's schema,
  // would take that read once it is written `new.schema`. The types of the file see its top only.
  for (const name of reads) {
    if (within(name, [workflow.indexed.at]) && visibleNames(writer, name).has(event.local)) {
      refuse(
        `Ce workflow a déjà une variable ${event.local} : changez l'événement dans la vue Code.`,
      );
    }
  }
  writer.change(current.from, current.to, `${event.local}.name`);
  for (const name of reads) writer.change(name.from, name.to, event.local);
  swapImport(writer, old, event.local, event.from, [current, ...reads]);
}

/** The new event's name, when the file imports one by it already: refused from another file. */
function checkNameOf(writer: Writer, workflow: WorkflowIn, event: { local: string; from: string }) {
  const imported = importsOf(writer.source)[event.local];
  if (imported === undefined) return;
  const file = (module: string) => resolveImport(workflow.indexed.path, module) ?? module;
  if (file(imported) !== file(event.from)) {
    refuse(
      `Un autre événement porte déjà le nom ${event.local} dans ce fichier : changez-le dans la vue Code.`,
    );
  }
}

/**
 * Refused when this workflow still reads the old event itself (`waitFor(old)`, `emit(old, …)`)
 * and reads its schema as a value besides its input (`old.schema.parse(…)`): that schema may be
 * the old event's there, which the new one's would parse wrongly, and tsc would not say (`parse`
 * takes anything). A type read on it (`typeof old.schema`) follows: tsc says what no longer fits.
 * `kept`: where the settings read the old event as they change, its trigger and its input.
 */
function checkOwnReads(
  writer: Writer,
  workflow: WorkflowIn,
  old: string,
  reads: SyntaxNode[],
  kept: SyntaxNode[],
) {
  const { source } = writer;
  const own = [workflow.indexed.at];
  // In this workflow, out of the settings that change with the event.
  const inCode = (node: SyntaxNode) => within(node, own) && !within(node, kept);
  const asValue = reads.some((node) => inCode(node) && !inType(node));
  if (!asValue) return;
  const asEvent = findAll(
    source.top,
    (node) =>
      readsName(node) && source.of(node) === old && inCode(node) && !schemaOf(source, node, old),
  );
  if (asEvent.length > 0) refuse(OWN_EVENT);
}

/** Whether a node is in a type: `typeof old.schema`. */
function inType(node: SyntaxNode) {
  for (let up = node.parent; up; up = up.parent) if (up.name === "TypeofType") return true;
  return false;
}

/**
 * The names `old` of the old event's schema (`old.schema`) that become the new event's: in the
 * workflow, and in the types the file builds on it. Refused when another workflow of the file
 * reads the old event, those types, this workflow's class (its run takes the input) or the code
 * of the file built on them, or when other code of the file reads the old event: it would read
 * the wrong one, or a change it does not know of.
 */
function schemaReads(writer: Writer, workflowIn: WorkflowIn, old: string): SyntaxNode[] {
  const { source } = writer;
  const workflow = workflowIn.indexed;
  const own = [workflow.at];
  const others = writer.workflows
    .filter((other) => other !== workflowIn)
    .map((other) => other.indexed.at);
  const types = typesOn(source, old);
  // Its input is the old event's schema (`setEvent` checked it): the type of its class, or of
  // its `defineWorkflow`, changes with the event, and so does the code that reads it.
  const changing = new Set(types.names);
  if (workflow.declaredAs !== undefined) changing.add(workflow.declaredAs);
  const built = builtOn(source, changing, [...own, ...others]);
  const imports = source.top.getChildren("ImportDeclaration");
  let readsBuilt = false;
  for (const node of findAll(source.top, (node) => readsName(node) || node.name === "TypeName")) {
    if (within(node, own) || within(node, imports)) continue;
    const name = source.of(node);
    if (within(node, others)) {
      // A read of the old event says so, wherever it is; else one of what is built on it.
      if (name === old) refuse(OTHER_WORKFLOW);
      readsBuilt ||= built.has(name);
    } else if (name === old && (!schemaOf(source, node, old) || !within(node, types.ranges))) {
      refuse(OTHER_CODE);
    }
  }
  if (readsBuilt) refuse(OTHER_BUILT);
  return findAll(source.top, (node) => node.name === "VariableName").filter(
    (node) => schemaOf(source, node, old) && within(node, [...own, ...types.ranges]),
  );
}
