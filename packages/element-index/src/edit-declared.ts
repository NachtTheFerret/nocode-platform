import type { SyntaxNode } from "@lezer/common";

import { setProperty } from "./edit-options";
import { quoted, type Writer } from "./edit-writer";
import { settingOf, workflowsIn } from "./read-file";
import { type KnownElement, resolveWorkflow } from "./resolve";
import { children, sourceOf } from "./syntax";
import type { IndexedWorkflow } from "./types";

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
 * written for a declaration written otherwise than as a list of strings, nor for a file whose
 * workflows the edit added or took out.
 */
export function syncDeclared(writer: Writer, after: string, elements: readonly KnownElement[]) {
  const afterFlows = workflowsIn(writer.path, sourceOf(after));
  if (afterFlows.length !== writer.workflows.length) return;
  for (const [index, workflow] of writer.workflows.entries()) {
    const object = workflow.object;
    // `defineWorkflow` takes no description of what it emits: only the decorator of a class.
    if (object?.name !== "ObjectExpression" || workflow.indexed.form === "define") continue;
    const before = resolveWorkflow(workflow.indexed, elements);
    const next = resolveWorkflow(afterFlows[index]!.indexed, elements);
    for (const field of ["emits", "waits"] as const) {
      const declared = declaredList(writer, object, field);
      if (declared === undefined) continue;
      const kept = updated(declared, before, next, field);
      if (kept === undefined) continue;
      setProperty(
        writer,
        object,
        field,
        kept.length === 0 ? undefined : `[${kept.map(quoted).join(", ")}]`,
        keep,
      );
    }
  }
}

/**
 * What the decorator declares in `field`: none written is an empty list; undefined when it is
 * written otherwise than as a list of strings, which the editor leaves as it is.
 */
function declaredList(writer: Writer, object: SyntaxNode, field: "emits" | "waits") {
  const { source } = writer;
  const value = settingOf(source, object, field);
  if (value === undefined) return [];
  if (value.name !== "ArrayExpression") return undefined;
  const strings = source.strings(value);
  return strings.length === children(value).length ? strings : undefined;
}

/** The new declaration, or undefined when the edit changed nothing of it. */
function updated(
  declared: readonly string[],
  before: IndexedWorkflow,
  after: IndexedWorkflow,
  field: "emits" | "waits",
) {
  const added = after[field].filter((event) => !before[field].includes(event));
  const gone = before[field].filter((event) => !after[field].includes(event));
  const kept = [
    ...declared.filter((event) => !gone.includes(event)),
    ...added.filter((event) => !declared.includes(event)),
  ];
  const same = kept.length === declared.length && kept.every((event, at) => event === declared[at]);
  return same ? undefined : kept;
}
