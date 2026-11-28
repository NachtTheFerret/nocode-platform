import type { SyntaxNode } from "@lezer/common";

import type { ValueEdit, ValueInput } from "./edit";
import { setOption, setProperty } from "./edit-options";
import { checkExpression, quoted, refuse, type Writer } from "./edit-writer";
import { scopeAt } from "./scope";
import { argumentsOf } from "./syntax";
import type { ScopeName } from "./types";
import { fieldsOf } from "./values";

// The values of a part (V3-valeur): the condition of an if, the fields of what an emission sends
// and of what a wait matches, the method, the address, the headers and the body of an HTTP step.
// A value is written as the editor gives it: a reference to a name the code has there, a fixed
// value, or an expression; each checked before it is written.

/** `input.order_id`, `label?.body.id`: a name, then names after dots. */
const REFERENCE = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

/** Makes the edit of a value. */
export function editValue(writer: Writer, edit: ValueEdit) {
  switch (edit.kind) {
    case "condition": {
      writer.partOfKind(edit.at, edit.undo, "if", "Une condition est celle d'un Si.");
      const test = writer.syntaxAt(edit.at, "IfStatement").getChild("ParenthesizedExpression");
      if (!test) refuse("Ce Si n'a pas de condition à modifier.");
      const code = codeOf(edit.value, scopeAt(writer.source, edit.at), "La condition");
      writer.change(test.from + 1, test.to - 1, code);
      break;
    }
    case "field":
      setField(writer, edit);
      break;
    case "request": {
      const { options, names } = requestOf(writer, edit.at, edit.undo);
      if (edit.method === undefined && edit.url === undefined) {
        refuse("Donnez à cette requête une méthode, une adresse ou les deux.");
      }
      if (edit.method !== undefined) {
        if (!METHODS.has(edit.method)) refuse(`${edit.method} n'est pas une méthode HTTP.`);
        setProperty(writer, options, "method", quoted(edit.method), emptied);
      }
      if (edit.url !== undefined) {
        setProperty(writer, options, "url", codeOf(edit.url, names, "L'adresse"), emptied);
      }
      break;
    }
  }
}

/** An object whose last property goes stays an object: `{}`. */
const emptied = () => refuse("Cette requête ne peut pas rester sans options.");

/** A field of what an emission sends, of what a wait matches, or of an HTTP step's request. */
function setField(writer: Writer, edit: Extract<ValueEdit, { kind: "field" }>) {
  const name = edit.name.trim();
  if (name === "" || /[\n\r]/.test(name)) refuse("Un champ a un nom, sur une ligne.");
  const written = IDENTIFIER.test(name) ? name : quoted(name);
  const value = (names: ScopeName[]) =>
    edit.value === undefined ? undefined : codeOf(edit.value, names, `Le champ ${name}`);
  switch (edit.in) {
    case "payload": {
      writer.partOfKind(edit.at, edit.undo, "emit", "Ces données sont celles d'un Émettre.");
      const call = writer.syntaxAt(edit.at, "CallExpression");
      const [event, payload] = argumentsOf(call);
      const code = value(scopeAt(writer.source, edit.at));
      if (!payload) {
        if (code === undefined) return;
        if (!event) refuse("Cet Émettre n'a pas d'événement.");
        writer.change(event.to, event.to, `, { ${written}: ${code} }`);
        return;
      }
      setProperty(
        writer,
        objectOf(writer, payload, NOT_FIELDS.payload),
        name,
        code,
        () => writer.change(payload.from, payload.to, "{}"),
        { written, fields: true },
      );
      return;
    }
    case "match": {
      writer.partOfKind(edit.at, edit.undo, "wait", "Une correspondance est celle d'un Attendre.");
      const call = writer.syntaxAt(edit.at, "CallExpression");
      const code = value(scopeAt(writer.source, edit.at));
      nested(writer, call, 1, "match", name, code, written);
      return;
    }
    case "headers":
    case "body": {
      const { call, names } = requestOf(writer, edit.at, edit.undo);
      nested(writer, call, 0, edit.in, name, value(names), written);
      return;
    }
  }
}

/**
 * A property of an object that is itself an option of a call (`match` of `waitFor`, `body` of
 * `httpRequest`): added with the option when the call has none, and the option goes with its last
 * property.
 */
function nested(
  writer: Writer,
  call: SyntaxNode,
  index: number,
  option: "match" | "headers" | "body",
  name: string,
  code: string | undefined,
  written: string,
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
    if (code !== undefined) setOption(writer, call, index, option, `{ ${written}: ${code} }`);
    return;
  }
  if (!entry.colon || !entry.value) refuse(NOT_FIELDS[option]);
  setProperty(
    writer,
    objectOf(writer, entry.value, NOT_FIELDS[option]),
    name,
    code,
    () => setOption(writer, call, index, option, undefined),
    { written, fields: true },
  );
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

/** The call `httpRequest(…)` of an HTTP step, its options, and the names its values can read. */
function requestOf(writer: Writer, at: number, undo: boolean | undefined) {
  const { node } = writer.partOfKind(at, undo, "step", "Une requête est celle d'une étape HTTP.");
  if (!node.request) refuse("Cette étape n'est pas un appel HTTP.");
  const call = writer.syntaxAt(node.request.at.from, "CallExpression");
  const options = argumentsOf(call)[0];
  if (options?.name !== "ObjectExpression") {
    refuse("Cette requête n'est pas écrite option par option : modifiez-la dans la vue Code.");
  }
  return { call, options, names: scopeAt(writer.source, node.request.at.from) };
}

/** The code of a value, checked: a name known there, a value the code can hold, an expression. */
export function codeOf(value: ValueInput, names: readonly ScopeName[], what: string): string {
  if ("reference" in value) {
    const reference = value.reference.trim();
    if (!REFERENCE.test(reference)) {
      refuse(`${what} : une référence est un nom suivi de ses champs, comme input.order_id.`);
    }
    const root = /^[A-Za-z_$][\w$]*/.exec(reference)?.[0] ?? "";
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
