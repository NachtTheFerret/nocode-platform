import type { SyntaxNode } from "@lezer/common";

import { setProperty } from "./edit-options";
import { quoted, refuse, type Writer } from "./edit-writer";
import { importsOf, settingOf, workflowsIn } from "./read-file";
import { eventNamer, type KnownElement, resolveWorkflow } from "./resolve";
import { children, sourceOf } from "./syntax";
import type { IndexedWorkflow } from "./types";
import { eventNamed } from "./workflow";

// What a workflow's decorator says it emits and waits for (`emits`, `waits`), kept in step with
// its steps by the edits of the editor. The admin API of a generated app describes its workflows
// from the decorator: a step « Émettre » added in the editor emitted an event that the console
// said no workflow emitted (test of 2026-12-13).

/** Its settings always keep their slug: they never go with their last property. */
const keep = () => {};

/**
 * Declares in each workflow's decorator what the edit made its steps emit or wait for, and takes
 * out what no step does any more: only what the edit changed, never an event declared for code
 * the reader does not follow (a helper that emits). `after` is the text once the edit is made;
 * `elements`, the index of the branch, names the events written by their definition
 * (`this.emit(orderPaidEvent, …)`): one it cannot name is left as the code has it. Nothing is
 * written for a declaration written otherwise than as a list of events, each by its name or by
 * its definition's (`orderPaidEvent.name`), nor for a file whose workflows the edit added or took
 * out.
 */
export function syncDeclared(writer: Writer, after: string, elements: readonly KnownElement[]) {
  const afterFlows = workflowsIn(writer.path, sourceOf(after));
  if (afterFlows.length !== writer.workflows.length) return;
  const eventOf = eventNamer(writer.path, elements);
  for (const [index, workflow] of writer.workflows.entries()) {
    const object = workflow.object;
    // `defineWorkflow` takes no description of what it emits: only the decorator of a class.
    if (object?.name !== "ObjectExpression" || workflow.indexed.form === "define") continue;
    const before = resolveWorkflow(workflow.indexed, elements);
    const next = resolveWorkflow(afterFlows[index]!.indexed, elements);
    for (const field of ["emits", "waits"] as const) {
      const declared = declaredList(writer, object, field, eventOf);
      if (declared === undefined) continue;
      const kept = updated(declared, before, next, field);
      if (kept === undefined) continue;
      setProperty(
        writer,
        object,
        field,
        kept.length === 0 ? undefined : `[${kept.map((item) => item.text).join(", ")}]`,
        keep,
      );
    }
  }
}

/** Adds an event to what the decorator of a workflow declares in `field`, after those there. */
export function declareEvent(
  writer: Writer,
  workflow: Writer["workflows"][number],
  field: "emits" | "waits",
  event: string,
) {
  const { object } = workflow;
  const declared =
    object?.name === "ObjectExpression" && workflow.indexed.form !== "define"
      ? // Its other events keep their words: which they are changes nothing here.
        declaredList(writer, object, field, () => undefined)
      : undefined;
  if (object === undefined || declared === undefined) {
    refuse(
      `Ce que ce workflow déclare dans ${field} est écrit en code : ajoutez-y ${event} dans la vue Code.`,
    );
  }
  const items = [...declared.map((item) => item.text), quoted(event)];
  setProperty(writer, object, field, `[${items.join(", ")}]`, keep);
}

/** An event of the list, as written; with no name when the index does not know its definition. */
interface DeclaredItem {
  text: string;
  event?: string;
}

/**
 * What the decorator declares in `field`: none written is an empty list; undefined when it holds
 * something else than events, which the editor leaves as it is.
 */
function declaredList(
  writer: Writer,
  object: SyntaxNode,
  field: "emits" | "waits",
  eventOf: ReturnType<typeof eventNamer>,
): DeclaredItem[] | undefined {
  const { source } = writer;
  const value = settingOf(source, object, field);
  if (value === undefined) return [];
  if (value.name !== "ArrayExpression") return undefined;
  const imports = importsOf(source);
  const items: DeclaredItem[] = [];
  for (const node of children(value)) {
    const { event, reference } = eventNamed(node, source, imports);
    if (event === undefined && !reference) return undefined;
    const name = event ?? eventOf(reference);
    items.push({ text: source.of(node), ...(name === undefined ? {} : { event: name }) });
  }
  return items;
}

/** The new declaration, or undefined when the edit changed nothing of it. */
function updated(
  declared: readonly DeclaredItem[],
  before: IndexedWorkflow,
  after: IndexedWorkflow,
  field: "emits" | "waits",
) {
  const added = after[field].filter((event) => !before[field].includes(event));
  const gone = before[field].filter((event) => !after[field].includes(event));
  const kept = [
    ...declared.filter((item) => item.event === undefined || !gone.includes(item.event)),
    ...added
      .filter((event) => !declared.some((item) => item.event === event))
      .map((event): DeclaredItem => ({ text: quoted(event), event })),
  ];
  const same = kept.length === declared.length && kept.every((item, at) => item === declared[at]);
  return same ? undefined : kept;
}
