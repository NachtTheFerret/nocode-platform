import type { SyntaxNode } from "@lezer/common";

import type { ValueEdit, ValueInput } from "./edit";
import { setOption, setProperty } from "./edit-options";
import { type Values, valuesAt } from "./edit-pass";
import {
  checkExpression,
  checkHeaderName,
  checkMethod,
  IDENTIFIER,
  quoted,
  refuse,
  type Writer,
} from "./edit-writer";
import { importsOf, type WorkflowIn } from "./read-file";
import { argumentsOf, children, findAll, parseErrors, Source } from "./syntax";
import type { ScopeName } from "./types";
import { fieldsOf, referenceOf } from "./values";
import { primitiveCall, stepCall } from "./workflow";

// The values of a part (V3-valeur): the condition of an if, the fields of what an emission sends
// and of what a wait matches, the method, the address, the headers and the body of an HTTP step.
// A value is written as the editor gives it: a reference to a name the code has there, a fixed
// value, or an expression; each checked before it is written. A value that calls a step or the
// engine stays as it is: the reader reads that call as a part, which would go with it.

const CALLS_A_STEP = "Cette valeur appelle une étape : modifiez-la dans la vue Code.";

/** Makes the edit of a value. */
export function editValue(writer: Writer, edit: ValueEdit) {
  switch (edit.kind) {
    case "condition": {
      const { workflow } = writer.partOfKind(
        edit.at,
        edit.undo,
        "if",
        "Une condition est celle d'un Si.",
      );
      const test = writer.syntaxAt(edit.at, "IfStatement").getChild("ParenthesizedExpression");
      if (!test) refuse("Ce Si n'a pas de condition à modifier.");
      if (callsAPart(writer, workflow, test)) {
        refuse("Cette condition appelle une étape : modifiez-la dans la vue Code.");
      }
      const code = valuesAt(writer, edit.at).code(edit.value, "La condition");
      writer.change(test.from + 1, test.to - 1, code);
      break;
    }
    case "field":
      setField(writer, edit);
      break;
    case "whole":
      setWhole(writer, edit);
      break;
    case "request": {
      const { options, values, workflow } = requestOf(writer, edit.at, edit.undo);
      if (edit.method === undefined && edit.url === undefined && edit.body === undefined) {
        refuse("Donnez à cette requête une méthode, une adresse ou un corps.");
      }
      // A shorthand `{ method, url }` becomes `method: …`, as a field does.
      if (edit.method !== undefined) {
        checkMethod(edit.method);
        setProperty(writer, options, "method", quoted(edit.method), keep, { fields: true });
      }
      if (edit.url !== undefined) {
        freeOf(writer, workflow, options, "url");
        const code = values.code(edit.url, "L'adresse");
        setProperty(writer, options, "url", code, keep, { fields: true });
      }
      if (edit.body !== undefined) {
        // A body that calls a step would take the step away with it.
        freeOf(writer, workflow, options, "body");
        const code = edit.body === null ? undefined : values.code(edit.body, "Le corps");
        setProperty(writer, options, "body", code, keep, { fields: true });
      }
      break;
    }
    case "argument":
      setArgument(writer, edit);
      break;
  }
}

/**
 * An input of a step written as a method: its argument replaced, or added after the last when the
 * call gives every input before it. Not one the code gives otherwise than one by one. A function's
 * parameters are in its own file, which the writer does not read: its inputs go by their place,
 * the one after those its call gives too, which the editor offers when the index names it.
 */
function setArgument(writer: Writer, edit: Extract<ValueEdit, { kind: "argument" }>) {
  const { node, workflow } = writer.partOfKind(
    edit.at,
    edit.undo,
    "step",
    "Une entrée est celle d'une étape.",
  );
  const { inputs } = node;
  if (!inputs && !node.calls) refuse("Cette étape ne prend pas d'entrée.");
  if (inputs && "code" in inputs) {
    refuse("Ces entrées ne sont pas écrites une par une : modifiez-les dans la vue Code.");
  }
  const call = writer.syntaxAt(edit.at, "CallExpression");
  const args = argumentsOf(call);
  const placed = Number.isInteger(edit.index) && edit.index >= 0;
  const input = placed ? (inputs?.values[edit.index] ?? (node.calls ? {} : undefined)) : undefined;
  if (!input) refuse("Cette étape n'a pas cette entrée.");
  if (edit.index > args.length) refuse("Donnez d'abord les entrées d'avant.");
  const named = input.name !== undefined && IDENTIFIER.test(input.name);
  const what = `L'entrée ${named ? input.name : edit.index + 1}`;
  const code = valuesAt(writer, edit.at).code(edit.value, what);
  const arg = args[edit.index];
  if (arg) {
    if (callsAPart(writer, workflow, arg)) refuse(CALLS_A_STEP);
    writer.change(arg.from, arg.to, code);
    return;
  }
  const last = args.at(-1);
  const list = call.getChild("ArgList");
  if (last) writer.change(last.to, last.to, `, ${code}`);
  else if (list) writer.change(list.from + 1, list.from + 1, code);
  else refuse("Cette étape n'a pas cette entrée.");
}

/** The method and the address are only ever set: their object is never left empty. */
const keep = () => undefined;

/** A field of what an emission sends, of what a wait matches, or of an HTTP step's request. */
function setField(writer: Writer, edit: Extract<ValueEdit, { kind: "field" }>) {
  // Found as written: the key the reader gives back, spaces and all.
  const { name } = edit;
  if (name.trim() === "" || /[\n\r]/.test(name)) refuse("Un champ a un nom, sur une ligne.");
  const written = IDENTIFIER.test(name) ? name : quoted(name);
  const value = (values: Values) =>
    edit.value === undefined ? undefined : values.code(edit.value, `Le champ ${name}`);
  switch (edit.in) {
    case "payload": {
      const { workflow } = writer.partOfKind(
        edit.at,
        edit.undo,
        "emit",
        "Ces données sont celles d'un Émettre.",
      );
      const call = writer.syntaxAt(edit.at, "CallExpression");
      const [event, payload] = argumentsOf(call);
      const code = value(valuesAt(writer, edit.at));
      if (!payload) {
        if (code === undefined) return;
        if (!event) refuse("Cet Émettre n'a pas d'événement.");
        writer.change(event.to, event.to, `, { ${written}: ${code} }`);
        return;
      }
      const object = objectOf(writer, payload, NOT_FIELDS.payload);
      freeOf(writer, workflow, object, name);
      setProperty(writer, object, name, code, () => writer.change(payload.from, payload.to, "{}"), {
        written,
        fields: true,
      });
      return;
    }
    case "match": {
      const { workflow } = writer.partOfKind(
        edit.at,
        edit.undo,
        "wait",
        "Une correspondance est celle d'un Attendre.",
      );
      const call = writer.syntaxAt(edit.at, "CallExpression");
      const code = value(valuesAt(writer, edit.at));
      nested(writer, workflow, call, 1, "match", { name, code, written });
      return;
    }
    case "headers":
    case "body": {
      const { call, values, workflow } = requestOf(writer, edit.at, edit.undo);
      // A header already written can be set and taken off whatever its name: only one added is
      // checked, so that a header the runtime could not send can still be fixed here.
      const adds = edit.in === "headers" ? () => checkHeaderName(name) : undefined;
      nested(writer, workflow, call, 0, edit.in, { name, code: value(values), written, adds });
      return;
    }
  }
}

/**
 * What an emission sends, what a wait matches or the headers of a request, replaced as a whole,
 * whatever it was written as: a value that calls a step is refused, since the step would go with
 * it.
 */
function setWhole(writer: Writer, edit: Extract<ValueEdit, { kind: "whole" }>) {
  const code = (values: Values, what: string) =>
    edit.value === null ? undefined : values.code(edit.value, what);
  switch (edit.in) {
    case "payload": {
      const { workflow } = writer.partOfKind(
        edit.at,
        edit.undo,
        "emit",
        "Ces données sont celles d'un Émettre.",
      );
      const call = writer.syntaxAt(edit.at, "CallExpression");
      const [event, payload] = argumentsOf(call);
      if (payload && callsAPart(writer, workflow, payload)) refuse(CALLS_A_STEP);
      // Taken off, an emission still sends something: `{}`, as when its last field goes.
      const data = code(valuesAt(writer, edit.at), "Les données") ?? (payload ? "{}" : "");
      if (payload) {
        writer.change(payload.from, payload.to, data);
        return;
      }
      if (data === "") return;
      if (!event) refuse("Cet Émettre n'a pas d'événement.");
      writer.change(event.to, event.to, `, ${data}`);
      return;
    }
    case "match": {
      const { workflow } = writer.partOfKind(
        edit.at,
        edit.undo,
        "wait",
        "Une correspondance est celle d'un Attendre.",
      );
      const call = writer.syntaxAt(edit.at, "CallExpression");
      const match = code(valuesAt(writer, edit.at), "La correspondance");
      const options = argumentsOf(call)[1];
      if (options?.name !== "ObjectExpression") {
        // None yet, or not an object: setOption adds them, or refuses them.
        setOption(writer, call, 1, "match", match);
        return;
      }
      freeOf(writer, workflow, options, "match");
      // `{ match }` becomes `match: …`; the options go with their last one, as setOption does.
      setProperty(
        writer,
        options,
        "match",
        match,
        () => setOption(writer, call, 1, "match", undefined),
        {
          fields: true,
        },
      );
      return;
    }
    case "headers": {
      const { options, values, workflow } = requestOf(writer, edit.at, edit.undo);
      freeOf(writer, workflow, options, "headers");
      setProperty(writer, options, "headers", code(values, "Les en-têtes"), keep, { fields: true });
      return;
    }
  }
}

/**
 * A property of an object that is itself an option of a call (`match` of `waitFor`, `body` of
 * `httpRequest`): added with the option when the call has none, and the option goes with its last
 * property. `adds` checks a property before it is added, never one already written.
 */
function nested(
  writer: Writer,
  workflow: WorkflowIn,
  call: SyntaxNode,
  index: number,
  option: "match" | "headers" | "body",
  {
    name,
    code,
    written,
    adds,
  }: { name: string; code: string | undefined; written: string; adds?: () => void },
) {
  const options = argumentsOf(call)[index];
  const entry =
    options?.name === "ObjectExpression"
      ? options
          .getChildren("Property")
          .map((property) => writer.source.entry(property))
          .find((one) => one?.key === option)
      : undefined;
  if (!entry) {
    if (code === undefined) return;
    adds?.();
    setOption(writer, call, index, option, `{ ${written}: ${code} }`);
    return;
  }
  if (!entry.colon || !entry.value) refuse(NOT_FIELDS[option]);
  const object = objectOf(writer, entry.value, NOT_FIELDS[option]);
  const exists = object
    .getChildren("Property")
    .some((property) => writer.source.entry(property)?.key === name);
  if (code !== undefined && !exists) adds?.();
  freeOf(writer, workflow, object, name);
  setProperty(writer, object, name, code, () => setOption(writer, call, index, option, undefined), {
    written,
    fields: true,
  });
}

/** Why an object that is not written field by field cannot be edited here. */
const NOT_FIELDS = {
  payload: "Ces données ne sont pas écrites champ par champ : modifiez-les dans la vue Code.",
  match: "Cette correspondance n'est pas écrite champ par champ : modifiez-la dans la vue Code.",
  headers: "Ces en-têtes ne sont pas écrits champ par champ : modifiez-les dans la vue Code.",
  body: "Ce corps n'est pas écrit champ par champ : modifiez-le dans la vue Code.",
};

/** An object written field by field, as the reader shows it, refused otherwise. */
function objectOf(writer: Writer, node: SyntaxNode, refusal: string) {
  if (!fieldsOf(node, writer.source)) refuse(refusal);
  return node;
}

/** Refused when the value of `key` in an object calls a part: a change would take it away. */
function freeOf(writer: Writer, workflow: WorkflowIn, object: SyntaxNode, key: string) {
  for (const property of object.getChildren("Property")) {
    const entry = writer.source.entry(property);
    if (entry?.key === key && entry.value && callsAPart(writer, workflow, entry.value)) {
      refuse(CALLS_A_STEP);
    }
  }
}

/** Whether code holds a call the reader reads as a part: a step, or the engine's. */
function callsAPart(writer: Writer, workflow: WorkflowIn, node: SyntaxNode) {
  const { source } = writer;
  const imports = importsOf(source);
  return findAll(node, (candidate) => candidate.name === "CallExpression").some(
    (call) =>
      primitiveCall(call, source, imports) !== undefined ||
      stepCall(call, source, workflow.klass) !== undefined,
  );
}

/** The call `httpRequest(…)` of an HTTP step, its options, and the names its values can read. */
function requestOf(writer: Writer, at: number, undo: boolean | undefined) {
  const { node, workflow } = writer.partOfKind(
    at,
    undo,
    "step",
    "Une requête est celle d'une étape HTTP.",
  );
  if (!node.request) refuse("Cette étape n'est pas un appel HTTP.");
  const call = writer.syntaxAt(node.request.at.from, "CallExpression");
  const options = argumentsOf(call)[0];
  if (options?.name !== "ObjectExpression") {
    refuse("Cette requête n'est pas écrite option par option : modifiez-la dans la vue Code.");
  }
  // A step written as a method is given what run has at its call: not one that undoes another.
  const values = valuesAt(writer, node.request.at.from, undo ? undefined : at);
  return { call, options, workflow, values };
}

/** The code of a value, checked: a name known there, a value the code can hold, an expression. */
export function codeOf(value: ValueInput, names: readonly ScopeName[], what: string): string {
  if ("reference" in value) {
    const reference = value.reference.trim();
    const root = referenceRoot(reference);
    if (root === undefined) {
      refuse(`${what} : une référence est un nom suivi de ses champs, comme input.order_id.`);
    }
    if (!names.some((known) => known.name === root)) {
      refuse(`${what} : ${root} n'est pas un nom connu à cet endroit.`);
    }
    return reference;
  }
  if ("fixed" in value) {
    const { fixed } = value;
    if (typeof fixed === "string") return quoted(fixed);
    if (typeof fixed === "number") {
      if (!Number.isFinite(fixed)) refuse(`${what} : ce nombre ne s'écrit pas.`);
      return String(fixed);
    }
    return String(fixed);
  }
  const code = value.expression.trim();
  checkExpression(code, what);
  return code;
}

/**
 * The name a reference starts with, read as the reader reads one (`input.order_id`,
 * `label?.body.id`); undefined when the code is not a reference.
 */
function referenceRoot(code: string) {
  const wrapped = `(${code});`;
  const source = new Source(wrapped);
  const [statement, ...others] = children(source.top);
  const expression = statement?.name === "ExpressionStatement" ? statement.firstChild : null;
  if (
    others.length > 0 ||
    parseErrors(source) > 0 ||
    expression?.name !== "ParenthesizedExpression" ||
    expression.from !== 0 ||
    expression.to !== wrapped.length - 1
  ) {
    return undefined;
  }
  const [inner, ...rest] = children(expression);
  return inner && rest.length === 0 ? referenceOf(inner, source)?.[0] : undefined;
}
