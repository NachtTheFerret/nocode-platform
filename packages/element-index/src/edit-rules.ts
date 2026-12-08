import type { SyntaxNode } from "@lezer/common";

import { type FieldAt, ruleSpot, type SchemaOwner } from "./edit-fields";
import { checkExpression, quoted, refuse, type Writer } from "./edit-writer";
import { isCheck, type Method } from "./schema-fields";
import { argumentsOf } from "./syntax";
import { calleeOf } from "./workflow";

// The rules in code of a zod schema (G3, « Contraintes en code »): on a field, in its popover, or
// on all the fields of a schema, under its table. The popover changes a rule that only checks, a
// `.refine(check, message?)` or a `.superRefine(check)`: its check, its message, or takes it off;
// and adds one, a `.refine`. A rule that changes the value (`.trim()`, `.transform(…)`) stays to
// the Code view: taking it off would change what the code after it receives.

/** A rule as the reader read it: where its method starts, from its dot, and its code. */
export interface RuleAt {
  at: number;
  code: string;
}

export type RuleEdit =
  /** A `.refine` at the end of a field's zod, or of its schema's; no message when it is empty. */
  | { kind: "rule-add"; on: FieldAt | SchemaOwner; check: string; message: string }
  | ({ kind: "rule-check"; check: string } & RuleAt)
  /** The message of a `.refine`: taken off when it is empty. */
  | ({ kind: "rule-message"; message: string } & RuleAt)
  | ({ kind: "rule-remove" } & RuleAt);

const GONE = "Cette règle n'est plus dans le code : elle a changé depuis.";
const IN_CODE = "Cette règle change la valeur : elle se change dans la vue Code.";
const CHECK = "Cette règle";

export function editRule(writer: Writer, edit: RuleEdit) {
  switch (edit.kind) {
    case "rule-add":
      addRule(writer, edit.on, edit.check, edit.message);
      break;
    case "rule-check":
      setCheck(writer, edit, edit.check);
      break;
    case "rule-message":
      setMessage(writer, edit, edit.message);
      break;
    case "rule-remove":
      removeRule(writer, edit);
      break;
  }
}

/** The method of a rule, where the reader read it; refused when its code changed since. */
function ruleAt(writer: Writer, { at, code }: RuleAt): Method {
  const { source } = writer;
  const end = at + code.length;
  // Its call ends where its code does.
  let node: SyntaxNode | null = source.top.resolveInner(end, -1);
  while (node && !(node.name === "CallExpression" && node.to === end)) node = node.parent;
  const callee = node && calleeOf(node);
  const object = callee?.name === "MemberExpression" ? callee.firstChild : null;
  const name = callee?.lastChild;
  if (!node || !object || name?.name !== "PropertyName" || source.text.slice(at, end) !== code) {
    return refuse(GONE);
  }
  return { name: source.of(name), args: argumentsOf(node), code, from: object.to, to: node.to };
}

/** The check typed, as an expression; refused when it reads as none. */
function checkOf(check: string) {
  const code = check.trim();
  checkExpression(code, CHECK);
  return code;
}

/** A `.refine` with its message when it has one: what « + Contrainte en code » writes. */
function addRule(writer: Writer, on: FieldAt | SchemaOwner, check: string, message: string) {
  const code = checkOf(check);
  const text = message.trim();
  const { at, lead } = ruleSpot(writer, on);
  writer.change(at, at, `${lead}.refine(${code}${text === "" ? "" : `, ${quoted(text)}`})`);
}

function setCheck(writer: Writer, rule: RuleAt, check: string) {
  const method = ruleAt(writer, rule);
  const [first] = method.args;
  if (!first || !isCheck(method)) refuse(IN_CODE);
  const code = checkOf(check);
  if (code !== writer.source.of(first)) writer.change(first.from, first.to, code);
}

function setMessage(writer: Writer, rule: RuleAt, message: string) {
  const { source } = writer;
  const method = ruleAt(writer, rule);
  const [first, second] = method.args;
  if (!first || !isCheck(method)) refuse(IN_CODE);
  if (method.name !== "refine") {
    refuse("Un .superRefine dit ses messages dans son code : il se change dans la vue Code.");
  }
  const current = source.string(second);
  if (second && current === undefined) {
    refuse("Son message est écrit en code : il se change dans la vue Code.");
  }
  const text = message.trim();
  if (text === (current ?? "")) return;
  if (!second) writer.change(first.to, first.to, `, ${quoted(text)}`);
  else if (text === "") writer.change(first.to, second.to, "");
  else writer.change(second.from, second.to, quoted(text));
}

function removeRule(writer: Writer, rule: RuleAt) {
  const method = ruleAt(writer, rule);
  if (!isCheck(method)) refuse(IN_CODE);
  // With what is before its dot: the line it is on in a chain on several lines.
  writer.change(method.from, method.to, "");
}
