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
  if (isReference(node, source)) return { kind: "reference", code };
  return { kind: "expression", code };
}

/**
 * `a`, `a.b`, `a?.b.c`: a name, then names after dots. `undefined` is not one: the editor would
 * offer it as a name the code has.
 */
function isReference(node: SyntaxNode, source: Source): boolean {
  if (node.name === "VariableName") return source.of(node) !== "undefined";
  if (node.name !== "MemberExpression") return false;
  const object = node.firstChild;
  const property = node.lastChild;
  return !!object && property?.name === "PropertyName" && isReference(object, source);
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
  return source.literal(node);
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
      // A shorthand: `{ label }` reads the name `label`.
      fields.push({ name: entry.key, value: { kind: "reference", code: entry.key } });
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
