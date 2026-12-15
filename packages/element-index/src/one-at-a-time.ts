import { tableOf } from "./resolve";
import type { IndexedWorkflow, Problem, SchemaField, SchemaShape } from "./types";

// What the project says of `oneAtATime`, a workflow whose runs go one at a time (ADR 0031): the
// fields it can go by, the one that is none, and the workflows that would need it (K19).

/** What these checks need of an element: the index of a branch, or what the API gives of it. */
interface Known {
  kind: string;
  path: string;
  declaredAs?: string;
  name?: string;
  columns?: readonly { name: string; unique?: true; primaryKey?: true }[];
  schema?: SchemaShape;
}

/** A field of an input by its path in it: `equipmentId`, `order.id`. */
const pathOf = (field: SchemaField) =>
  field.parent === undefined ? field.name : `${field.parent}.${field.name}`;

/**
 * The fields of an input a workflow can go one at a time by, as `oneAtATime` names them: one value
 * a run, so neither an object nor anything of a list.
 */
export function turnFields(input: SchemaShape | undefined): string[] {
  return (input?.fields ?? [])
    .filter((field) => field.type !== "object" && !field.array)
    .map(pathOf)
    .filter((path) => !path.includes("[]"));
}

/** The input of a workflow, read field by field: its own, or that of the event that starts it. */
export function inputOf(
  workflow: IndexedWorkflow,
  elements: readonly Known[],
): SchemaShape | undefined {
  const { trigger } = workflow;
  if (workflow.input || workflow.inputOf !== "event" || trigger.type !== "event") {
    return workflow.input;
  }
  return elements.find((element) => element.kind === "event" && element.name === trigger.event)
    ?.schema;
}

const DONE = { insert: "ajoute", update: "modifie", delete: "supprime" } as const;

/**
 * What is to say of the runs of a workflow that go together, or one at a time: the workflow is one
 * resolved in its project. A warning: that two runs at once are no harm, only the owner knows.
 */
export function turnProblems(workflow: IndexedWorkflow, elements: readonly Known[]): Problem[] {
  const name = workflow.slug ?? workflow.path.slice(workflow.path.lastIndexOf("/") + 1);
  const { oneAtATime } = workflow;
  if (typeof oneAtATime === "string") {
    const input = inputOf(workflow, elements);
    // An input the reader does not read, or not whole, may have it.
    const known =
      !input ||
      input.fields.some(
        (field) =>
          oneAtATime === pathOf(field) ||
          (field.type === "code" && oneAtATime.startsWith(`${pathOf(field)}.`)),
      );
    return known
      ? []
      : [
          {
            severity: "warning",
            code: "one-at-a-time-unknown-field",
            message: `${name} fait passer ses runs un par un par ${oneAtATime}, qui n'est pas un champ de son entrée : tous attendent les uns derrière les autres. Choisissez un champ dans ses réglages.`,
            path: workflow.path,
            at: workflow.at,
          },
        ];
  }
  // Only of the requests: anyone can send two at once. Two events of one order at the same moment
  // are rare, and a warning on each workflow that marks an order would be read no more.
  if (
    workflow.trigger.type !== "http" ||
    oneAtATime === true ||
    workflow.asCode?.oneAtATime !== undefined
  ) {
    return [];
  }
  const said = new Set<string>();
  return (workflow.decidedWrites ?? []).flatMap((write): Problem[] => {
    const table = tableOf(workflow.path, write.table, elements);
    const refused = write.absentBy?.some((column) =>
      table?.columns?.some(
        (each) => each.name === column && (each.unique === true || each.primaryKey === true),
      ),
    );
    const tableName = table?.name ?? write.table.local;
    if (refused || said.has(tableName)) return [];
    said.add(tableName);
    const unique =
      write.absentBy?.length === 1 ? `, ou rendez ${write.absentBy[0]} unique dans la table` : "";
    return [
      {
        severity: "warning",
        code: "read-then-write",
        message: `${name} lit ${tableName}, décide, puis y ${DONE[write.operation]} une ligne : deux demandes en même temps lisent la même chose, et le font toutes les deux. Dans ses réglages, choisissez « Un seul à la fois »${unique}.`,
        path: workflow.path,
        at: write.at,
      },
    ];
  });
}
