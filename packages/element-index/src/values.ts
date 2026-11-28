import type { SyntaxNode } from "@lezer/common";

import { type Source } from "./syntax";
import type { Fields, Value, ValueField } from "./types";

// The values the code gives to the parts of a workflow (V3-valeur): what an emission sends, what
// a wait matches, the condition of an if, what an HTTP step sends. Each is read as the editor
// shows it: a reference to a name, a fixed value, or an expression.

/** A value as the code writes it: a reference, a fixed value, or any other expression. */
export function valueOf(node: SyntaxNode, source: Source): Value {
  const code = source.of(node).trim();
  const fixed = fixedOf(node, source);
  if (fixed !== undefined) return { kind: "fixed", code, fixed };
  if (referenceOf(node, source)) return { kind: "reference", code };
  return { kind: "expression", code };
}

/**
 * Names the code reads that are no name it has: globals of JavaScript the editor would offer as
 * one, and that the writer would refuse.
 */
const NOT_NAMES = new Set(["undefined", "NaN", "Infinity", "globalThis"]);

/**
 * `a`, `a.b`, `a?.b.c`: a name, then names after dots, as its path (`["a", "b", "c"]`); and a
 * shorthand `{ url }`, the name it reads. Undefined for anything else, and for a global.
 */
export function referenceOf(node: SyntaxNode, source: Source): string[] | undefined {
  const path = node.name === "PropertyDefinition" ? [source.of(node)] : source.path(node);
  return path?.[0] === undefined || NOT_NAMES.has(path[0]) ? undefined : path;
}

/** A string (a template with no `${}` nor escape too), a number, possibly negative, a boolean, `null`. */
function fixedOf(node: SyntaxNode, source: Source): string | number | boolean | null | undefined {
  if (node.name === "null") return null;
  if (node.name === "UnaryExpression") {
    const [sign, operand] = [node.firstChild, node.lastChild];
    if (sign && operand?.name === "Number" && source.of(sign) === "-") {
      const value = source.literal(operand);
      return typeof value === "number" ? -value : undefined;
    }
    return undefined;
  }
  // A template is a fixed value only when it says what it holds: no `${}`, no escape.
  if (node.name === "TemplateString" && source.of(node).includes("\\")) return undefined;
  // A string only with the escapes JSON reads (`\x41`, `\0` are read otherwise): what it holds.
  if (node.name === "String" && !plainEscapes(source.of(node))) return undefined;
  return source.literal(node);
}

/** Whether each escape of a quoted string is one JSON reads, its own quote for `\"` or `\'`. */
function plainEscapes(text: string) {
  const quote = text[0];
  for (let index = text.indexOf("\\"); index !== -1; index = text.indexOf("\\", index + 2)) {
    const next = text.slice(index + 1, index + 6);
    if (next[0] !== quote && !/^(?:[\\/bfnrt]|u[0-9a-fA-F]{4})/.test(next)) return false;
  }
  return true;
}

/**
 * The fields of an object literal, each value read as a {@link Value}: `{ order_id: input.order_id,
 * label }`. Undefined when it is not written as plain properties (a spread, a method, a computed
 * key): the editor leaves it to the code view.
 */
export function fieldsOf(object: SyntaxNode, source: Source): ValueField[] | undefined {
  if (object.name !== "ObjectExpression") return undefined;
  const fields: ValueField[] = [];
  for (const property of object.getChildren("Property")) {
    const entry = source.entry(property);
    if (!entry) return undefined;
    if (entry.colon && entry.value) {
      fields.push({ name: entry.key, value: valueOf(entry.value, source) });
    } else if (!entry.colon && !entry.value) {
      // A shorthand: `{ label }` reads the name `label`, and `{ undefined }` a global, as the
      // colon form does.
      const name = property.getChild("PropertyDefinition");
      fields.push({
        name: entry.key,
        value: name ? valueOf(name, source) : { kind: "reference", code: entry.key },
      });
    } else {
      return undefined;
    }
  }
  return fields;
}

/** An object the editor shows field by field, or its code when it cannot. */
export function fieldsOrCode(node: SyntaxNode, source: Source): Fields {
  const fields = fieldsOf(node, source);
  return fields ? { fields } : { code: source.of(node).trim() };
}
