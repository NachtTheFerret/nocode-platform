import type { SyntaxNode } from "@lezer/common";

import type { ValueInput } from "./edit";
import { codeOf } from "./edit-values";
import { refuse, type Writer } from "./edit-writer";
import { callsOfStep, passableAt, reachableAt, scopeAt, stepPlaceAt } from "./scope";
import { children, findAll, Source } from "./syntax";

// What a step written as a method is given from `run` (test of 2026-12-13, J13). The engine runs
// a step with the arguments of its call (`this.row(input.id)`), and its method sees nothing of
// `run`: a value of its drawer that reads the input of `run` or what an earlier step gave has it
// passed, a parameter of its method and an argument of its call, under the same name. The input is
// added to `run` the first time a value reads it: « Nouveau workflow » writes `run()`, since an
// unused parameter warns in the lint of the app. Every value of one edit is written first: what
// they pass is written once, after them (`writePasses`).

/**
 * The names a value written at `at` can read, and its code: checked, and what it reads that its
 * place does not see passed. `call` is where its step is called from `run`, for a step written as
 * a method; none for a part of `run`, and for a step that undoes another, which the engine calls.
 */
export function valuesAt(writer: Writer, at: number, call?: number) {
  const names = reachableAt(writer.source, at, call);
  // A name run has that cannot be passed is still known: `pass` says why it is refused.
  const known = [
    ...names,
    ...passableAt(writer.source, at, call).filter(
      (name) => !names.some((listed) => listed.name === name.name),
    ),
  ];
  return {
    names,
    code(value: ValueInput, what: string) {
      const code = codeOf(value, known, what);
      pass(writer, code, at, call, what);
      return code;
    },
  };
}

export type Values = ReturnType<typeof valuesAt>;

/** Notes what `code`, written at `at`, reads that it has to be given; refused when it cannot be. */
function pass(writer: Writer, code: string, at: number, call: number | undefined, what: string) {
  const free = freeNames(code);
  if (free.size === 0) return;
  const own = new Set(scopeAt(writer.source, at).map((name) => name.name));
  const place = stepPlaceAt(writer.source, at);
  for (const candidate of passableAt(writer.source, at, call)) {
    if (!free.has(candidate.name) || own.has(candidate.name) || !place) continue;
    const { name, passAs } = candidate;
    if (passAs === undefined) {
      refuse(
        `${what} : ${name} n'a pas de type écrit, l'étape ne peut pas le recevoir : passez-le-lui dans la vue Code.`,
      );
    }
    if (candidate.missing) writer.passes.input = place.run;
    if (place.method.from === place.run.from) continue;
    const method = place.name ?? "";
    if (candidate.conflict) {
      refuse(
        `${what} : la méthode ${method} a déjà un nom ${name}, l'étape ne peut pas le recevoir : passez-le-lui dans la vue Code.`,
      );
    }
    const calls = callsOfStep(place.body, method, writer.source);
    if (calls.length > 1) {
      refuse(
        `${what} : la méthode ${method} est appelée à plusieurs endroits : passez-lui ${name} dans la vue Code.`,
      );
    }
    const [called] = calls;
    if (!called) continue;
    const given = writer.passes.steps.get(place.method.from) ?? {
      method: place.method,
      call: called,
      names: [],
    };
    if (!given.names.some((known) => known.name === name)) given.names.push({ name, type: passAs });
    writer.passes.steps.set(place.method.from, given);
  }
}

/** The names a code reads that it does not bind itself (the parameters of an arrow in it). */
function freeNames(code: string) {
  const source = new Source(`(${code});`);
  const named = (kind: string) =>
    new Set(findAll(source.top, (node) => node.name === kind).map((node) => source.of(node)));
  const bound = named("VariableDefinition");
  return new Set([...named("VariableName")].filter((name) => !bound.has(name)));
}

/** Writes what the values of the edit pass: the input of `run`, the parameters and arguments. */
export function writePasses(writer: Writer) {
  const { input, steps } = writer.passes;
  if (input) addAfterLast(writer, input.getChild("ParamList"), ["input: Input"]);
  for (const { method, call, names } of steps.values()) {
    addAfterLast(
      writer,
      method.getChild("ParamList"),
      names.map(({ name, type }) => `${name}: ${type}`),
      true,
    );
    addAfterLast(
      writer,
      call.getChild("ArgList"),
      names.map(({ name }) => name),
    );
  }
}

/**
 * Adds `items` at the end of a list of parameters or arguments, after a trailing comma too. A
 * parameter added after one that may be left out would not compile: refused.
 */
function addAfterLast(
  writer: Writer,
  list: SyntaxNode | null,
  items: readonly string[],
  parameters = false,
) {
  if (!list || items.length === 0)
    refuse("Cette étape ne peut pas recevoir de valeur : modifiez-la dans la vue Code.");
  const inside = writer.text.slice(list.from + 1, list.to - 1);
  const leftOut = (node: SyntaxNode) => ["Optional", "Equals", "Spread"].includes(node.name);
  if (parameters && children(list).some(leftOut)) {
    refuse(
      "La méthode de l'étape a un paramètre facultatif : passez-lui cette valeur dans la vue Code.",
    );
  }
  const trimmed = inside.trimEnd();
  const end = list.from + 1 + trimmed.length;
  const joined = items.join(", ");
  if (trimmed.trim() === "") writer.change(list.from + 1, list.from + 1, joined);
  else writer.change(end, end, trimmed.endsWith(",") ? ` ${joined}` : `, ${joined}`);
}
