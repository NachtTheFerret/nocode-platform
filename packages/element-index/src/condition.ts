import type { SyntaxNode } from "@lezer/common";

import { Source, argumentsOf, children } from "./syntax";

/** A piece of a condition said in words: words, or code shown as it is written. */
export interface Words {
  text: string;
  code?: true;
}

const EMPTY = new Set(["null", "undefined", '""', "''", "``"]);

/** A comparison as the drawer writes the conditions of a database step: `>=` is `≥`. */
const SYMBOLS: Record<string, string> = {
  "===": "=",
  "==": "=",
  "!==": "≠",
  "!=": "≠",
  ">": ">",
  ">=": "≥",
  "<": "<",
  "<=": "≤",
};

/**
 * A condition as the schemas read it (P10 A, ADR 0019): only its operators turn into words or
 * signs, `&&` « et », `||` « ou », `!x` « pas x », `>=` « ≥ », `x === null` « x est vide »,
 * `list.includes(x)` « list contient x ». The names and values it speaks of stay code, and a
 * computation or a call stays one piece of code, so the sentence says no more than the code does.
 */
export function conditionInWords(condition: string): Words[] {
  const source = new Source(`(${condition});`);
  const outer = source.top.firstChild?.firstChild;
  const inner = outer?.name === "ParenthesizedExpression" ? children(outer)[0] : undefined;
  if (!inner || inner.to !== outer!.to - 1 || hasError(source.top)) {
    return [{ text: condition, code: true }];
  }
  return joined(sentence(source, inner));
}

function sentence(source: Source, node: SyntaxNode): Words[] {
  const [first, operator, second] = children(node);
  switch (node.name) {
    case "ParenthesizedExpression":
      return first ? sentence(source, first) : code(source, node);
    case "AwaitExpression":
      return node.lastChild ? sentence(source, node.lastChild) : code(source, node);
    case "UnaryExpression":
      if (source.of(first!) === "!" && operator) {
        const included = includesOf(source, operator);
        if (included) {
          return [
            ...value(source, included.list),
            { text: " ne contient pas " },
            ...value(source, included.item),
          ];
        }
        return isQuestion(unwrapped(operator))
          ? [{ text: "pas (" }, ...sentence(source, operator), { text: ")" }]
          : [{ text: "pas " }, ...value(source, operator)];
      }
      return code(source, node);
    case "BinaryExpression": {
      if (!first || !operator || !second) return code(source, node);
      const op = source.of(operator);
      if (operator.name === "LogicOp" && (op === "&&" || op === "||")) {
        const word = op === "&&" ? " et " : " ou ";
        return [...side(source, first, op), { text: word }, ...side(source, second, op)];
      }
      if (operator.name === "CompareOp") return comparison(source, node, first, op, second);
      return code(source, node);
    }
    default: {
      const included = includesOf(source, node);
      if (included) {
        return [
          ...value(source, included.list),
          { text: " contient " },
          ...value(source, included.item),
        ];
      }
      // A value alone reads as it is: « Si `payment.declined` ».
      return value(source, node);
    }
  }
}

/** `list.includes(item)`, one item asked: what it asks of what. */
function includesOf(source: Source, node: SyntaxNode) {
  const call = unwrapped(node);
  const callee = call.name === "CallExpression" ? call.firstChild : null;
  const [item, ...more] = call.name === "CallExpression" ? argumentsOf(call) : [];
  if (
    callee?.name !== "MemberExpression" ||
    callee.lastChild?.name !== "PropertyName" ||
    source.of(callee.lastChild) !== "includes" ||
    !callee.firstChild ||
    !item ||
    more.length > 0 ||
    item.name === "Spread"
  ) {
    return undefined;
  }
  return { list: callee.firstChild, item };
}

/** `a === b`, `a > b`: what is empty, and the order of the sides, read as one would say it. */
function comparison(
  source: Source,
  node: SyntaxNode,
  left: SyntaxNode,
  op: string,
  right: SyntaxNode,
): Words[] {
  // `null === a` reads as `a === null`.
  if (EMPTY.has(source.of(left)) && !EMPTY.has(source.of(right))) {
    const turned = { "<": ">", ">": "<", "<=": ">=", ">=": "<=" }[op] ?? op;
    return comparison(source, node, right, turned, left);
  }
  const equal = op === "===" || op === "==";
  const unequal = op === "!==" || op === "!=";
  const other = source.of(right);
  // A list with no item: `items.length === 0`.
  const counted = lengthOf(source, left);
  if (counted && other === "0" && (equal || unequal || op === ">")) {
    return [...value(source, counted), { text: equal ? " est vide" : " n'est pas vide" }];
  }
  if (EMPTY.has(other) && (equal || unequal)) {
    return [...value(source, left), { text: equal ? " est vide" : " n'est pas vide" }];
  }
  if ((other === "true" || other === "false") && (equal || unequal)) {
    const yes = (other === "true") === equal;
    return [...value(source, left), { text: yes ? " est vrai" : " est faux" }];
  }
  const symbol = SYMBOLS[op];
  if (!symbol) return code(source, node);
  return [...value(source, left), { text: ` ${symbol} ` }, ...value(source, right)];
}

/** One side of `&&` or `||`: in parentheses when it joins with the other word. */
function side(source: Source, node: SyntaxNode, op: string): Words[] {
  const bare = unwrapped(node);
  const [, operator] = children(bare);
  const mixed =
    bare.name === "BinaryExpression" &&
    operator?.name === "LogicOp" &&
    ["&&", "||"].includes(source.of(operator)) &&
    source.of(operator) !== op;
  const words = sentence(source, bare);
  return mixed ? [{ text: "(" }, ...words, { text: ")" }] : words;
}

/** What a sentence speaks of, as code: the key of a step it calls rather than the whole call. */
function value(source: Source, node: SyntaxNode): Words[] {
  const bare = unwrapped(node);
  const called = bare.name === "AwaitExpression" ? bare.lastChild : bare;
  if (called?.name === "CallExpression") {
    const callee = source.path(called.firstChild);
    const key = source.string(argumentsOf(called)[0]);
    if (callee?.at(-1) === "step" && key !== undefined) return [{ text: key, code: true }];
  }
  return code(source, bare);
}

/** `items.length` gives `items`. */
function lengthOf(source: Source, node: SyntaxNode) {
  const bare = unwrapped(node);
  if (bare.name !== "MemberExpression" || source.of(bare.lastChild!) !== "length") return undefined;
  return bare.firstChild ?? undefined;
}

/** A comparison or a `&&`/`||`: what « pas » takes in parentheses. */
function isQuestion(node: SyntaxNode) {
  return node.name === "BinaryExpression";
}

function unwrapped(node: SyntaxNode): SyntaxNode {
  if (node.name !== "ParenthesizedExpression") return node;
  const [inner] = children(node);
  return inner ? unwrapped(inner) : node;
}

const code = (source: Source, node: SyntaxNode): Words[] => [{ text: source.of(node), code: true }];

function hasError(node: SyntaxNode) {
  let found = false;
  node.cursor().iterate((child) => {
    if (child.type.isError) found = true;
  });
  return found;
}

/** Words next to words, as one piece. */
function joined(words: Words[]): Words[] {
  const out: Words[] = [];
  for (const piece of words) {
    const last = out.at(-1);
    if (last && !last.code && !piece.code) last.text += piece.text;
    else out.push({ ...piece });
  }
  return out;
}
