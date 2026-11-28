import type { SyntaxNode } from "@lezer/common";

import type { WorkflowEdit } from "./edit";
import { dropUnusedImports, ensureImport, importsAlready, replaceImport } from "./edit-imports";
import { setProperty } from "./edit-options";
import { checkMethod, quoted, readsName, refuse, within, type Writer } from "./edit-writer";
import type { WorkflowIn } from "./read-file";
import { argumentsOf, findAll } from "./syntax";

// The settings of a workflow (maquette V2-workflow-reglages), in its `@Workflow({ … })` or the
// object `defineWorkflow` is given: its name, its documentation, whether a run that fails undoes
// what its steps did, the event that starts it, the route that calls it. Its slug stays: the
// runs under way and the journal know the workflow by it.

/** Makes the edit of a setting of a workflow. */
export function editWorkflowSetting(writer: Writer, edit: WorkflowEdit) {
  const workflow = writer.workflows[edit.workflow];
  if (!workflow) refuse("Ce workflow n'est plus dans le fichier.");
  const settings = settingsOf(workflow);
  switch (edit.kind) {
    case "workflow-name": {
      const name = edit.name.trim();
      if (name === "" || /[\n\r]/.test(name)) refuse("Un workflow a un nom, sur une ligne.");
      setProperty(writer, settings, "name", quoted(name), keep);
      return;
    }
    case "workflow-description": {
      const text = edit.description.replace(/\r\n?/g, "\n").trimEnd();
      setProperty(writer, settings, "description", text === "" ? undefined : written(text), keep);
      return;
    }
    case "workflow-rollback":
      // Undoing is what the engine does unless told otherwise: then the code says nothing.
      setProperty(
        writer,
        settings,
        "rollbackOnFailure",
        edit.rollbackOnFailure ? undefined : "false",
        keep,
      );
      return;
    case "workflow-event":
      setEvent(writer, workflow, settings, edit.event);
      return;
    case "workflow-route":
      setRoute(writer, workflow, settings, edit.method, edit.path);
      return;
  }
}

/** Its settings always keep their slug: they never go with their last property. */
const keep = () => {};

/**
 * A text as the formatter writes it: a string on one line, a template on several (its lines as
 * they are, from the start of the line), with what would end or open something in it escaped.
 */
function written(text: string) {
  if (!text.includes("\n")) return quoted(text);
  return `\`${text.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${")}\``;
}

/** The object of a workflow's settings: the argument of its decorator, or of `defineWorkflow`. */
function settingsOf(workflow: WorkflowIn): SyntaxNode {
  const node = workflow.settingsAt;
  const object =
    node.name === "ObjectExpression"
      ? node
      : argumentsOf(
          findAll(node, (candidate) => candidate.name === "CallExpression")[0] ?? node,
        )[0];
  if (object?.name !== "ObjectExpression") {
    refuse(
      "Les réglages de ce workflow ne sont pas écrits tels quels : modifiez-les dans la vue Code.",
    );
  }
  return object;
}

/** The value of a property of an object, written `key: value`. */
function valueOf(writer: Writer, object: SyntaxNode, key: string) {
  for (const property of object.getChildren("Property")) {
    const entry = writer.source.entry(property);
    if (entry?.key === key) return entry.colon ? entry.value : undefined;
  }
  return undefined;
}

/**
 * The event that starts it: `trigger.event` names the new one (`newEvent.name`), and its input
 * the new one's schema wherever the file says the old one's (`input: old.schema`, the type
 * `z.output<typeof old.schema>`). The new event is imported; the old one goes when nothing reads
 * it any more.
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
  const trigger = valueOf(writer, settings, "trigger");
  const current =
    trigger?.name === "ObjectExpression" ? valueOf(writer, trigger, "event") : undefined;
  if (!current)
    refuse("L'événement de ce workflow n'est pas écrit tel quel : modifiez-le dans la vue Code.");
  const path = source.path(current);
  const old = path?.length === 2 && path[1] === "name" ? path[0] : undefined;
  if (old === event.local) return;
  const replaced: { from: number; to: number }[] = [{ from: current.from, to: current.to }];
  writer.change(current.from, current.to, `${event.local}.name`);
  if (old !== undefined) {
    // What its input is: the old event's schema, wherever the file reads it.
    for (const member of findAll(source.top, (node) => node.name === "MemberExpression")) {
      const read = source.path(member);
      const object = member.firstChild;
      if (read?.length !== 2 || read[0] !== old || read[1] !== "schema" || !object) continue;
      if (member.from >= current.from && member.to <= current.to) continue;
      writer.change(object.from, object.to, event.local);
      replaced.push({ from: object.from, to: object.to });
    }
  }
  // The new event imported already: only the old one may go.
  if (importsAlready(writer, event.local, event.from)) {
    dropUnusedImports(writer, replaced);
    return;
  }
  // Nothing else reads the old one: its import becomes the new one's, in place.
  const imports = source.top.getChildren("ImportDeclaration");
  const stillRead =
    old !== undefined &&
    findAll(source.top, readsName).some(
      (node) => source.of(node) === old && !within(node, replaced) && !within(node, imports),
    );
  if (old !== undefined && !stillRead && replaceImport(writer, old, event.local, event.from)) {
    return;
  }
  ensureImport(writer, event.local, event.from);
  dropUnusedImports(writer, replaced);
}

/**
 * The route that calls an HTTP workflow: `route: { method, path }`, added when it has none. A path
 * starts with `/` and has no space; a method is one of HTTP's.
 */
function setRoute(
  writer: Writer,
  workflow: WorkflowIn,
  settings: SyntaxNode,
  method: string | undefined,
  path: string | undefined,
) {
  if (workflow.indexed.trigger.type !== "http")
    refuse("Ce workflow n'est pas lancé par une requête HTTP.");
  if (method === undefined && path === undefined)
    refuse("Donnez à cette route une méthode, un chemin ou les deux.");
  if (method !== undefined) checkMethod(method);
  if (path !== undefined && !/^\/\S*$/.test(path)) {
    refuse("Un chemin commence par / et n'a pas d'espace : /orders/:id.");
  }
  const route = valueOf(writer, settings, "route");
  if (!route) {
    const given = [
      ...(method === undefined ? [] : [`method: ${quoted(method)}`]),
      ...(path === undefined ? [] : [`path: ${quoted(path)}`]),
    ];
    setProperty(writer, settings, "route", `{ ${given.join(", ")} }`, keep);
    return;
  }
  if (route.name !== "ObjectExpression") {
    refuse("La route de ce workflow n'est pas écrite telle quelle : modifiez-la dans la vue Code.");
  }
  if (method !== undefined) setProperty(writer, route, "method", quoted(method), keep);
  if (path !== undefined) setProperty(writer, route, "path", quoted(path), keep);
}
