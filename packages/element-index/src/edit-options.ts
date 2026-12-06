import type { SyntaxNode } from "@lezer/common";

import type { SettingEdit } from "./edit";
import {
  checkDuration,
  checkExpression,
  checkStatus,
  indentOf,
  linesOf,
  quoted,
  refuse,
  removeLines,
  type Writer,
} from "./edit-writer";
import { argumentsOf, nextCode } from "./syntax";

// The settings of a part: a property of the options its call or its `@Step` takes, the duration
// of a sleep, the status and the message of a failure. What a person gives is checked first.

/** Makes the edit of a setting, checked as the engine would take it. */
export function editSetting(writer: Writer, edit: SettingEdit) {
  switch (edit.kind) {
    case "attempts":
      if (edit.attempts !== undefined && (!Number.isInteger(edit.attempts) || edit.attempts < 1)) {
        refuse("Le nombre d'essais est un entier, au moins 1.");
      }
      setStepOption(
        writer,
        edit.at,
        edit.undo,
        "attempts",
        edit.attempts === undefined ? undefined : String(edit.attempts),
      );
      break;
    case "backoff":
      if (edit.backoff !== undefined) checkDuration(edit.backoff, "Un délai");
      setStepOption(
        writer,
        edit.at,
        edit.undo,
        "backoff",
        edit.backoff === undefined ? undefined : quoted(edit.backoff),
      );
      break;
    case "on-failure": {
      const value = edit.skipWith?.trim();
      if (value === "") refuse("La valeur avec laquelle le run continue ne peut pas être vide.");
      if (value !== undefined) {
        checkExpression(value, "La valeur avec laquelle le run continue");
      }
      setStepOption(
        writer,
        edit.at,
        edit.undo,
        "onFailure",
        value === undefined ? undefined : `{ action: "skip", value: ${value} }`,
      );
      break;
    }
    case "duration": {
      writer.partOfKind(edit.at, edit.undo, "sleep", "Une durée est celle d'un Dormir.");
      checkDuration(edit.duration, "Une durée");
      const first = argumentsOf(writer.syntaxAt(edit.at, "CallExpression"))[0];
      if (!first) refuse("Ce Dormir n'a pas de durée à modifier.");
      writer.change(first.from, first.to, quoted(edit.duration));
      break;
    }
    case "timeout":
      writer.partOfKind(edit.at, edit.undo, "wait", "Un délai d'attente est celui d'un Attendre.");
      if (edit.timeout !== undefined) checkDuration(edit.timeout, "Un délai");
      setOption(
        writer,
        writer.syntaxAt(edit.at, "CallExpression"),
        1,
        "timeout",
        edit.timeout === undefined ? undefined : quoted(edit.timeout),
      );
      break;
    case "failure":
      writer.partOfKind(
        edit.at,
        edit.undo,
        "fail",
        "Un code et un message sont ceux d'un Échouer.",
      );
      if (edit.status === undefined && edit.message === undefined) {
        refuse("Donnez à cet échec un code, un message ou les deux.");
      }
      if (edit.status !== undefined) checkStatus(edit.status);
      setFailure(writer, edit.at, edit.status, edit.message);
      break;
    case "scope":
      writer.partOfKind(edit.at, edit.undo, "rollback", "Une portée est celle d'un Défaire.");
      setOption(
        writer,
        writer.syntaxAt(edit.at, "CallExpression"),
        0,
        "scope",
        edit.scope === "run" ? quoted("run") : undefined,
      );
      break;
  }
}

/**
 * Sets a property of the options a call takes at `index` (an object), or takes it off: the
 * object is added when the call has none, and goes when its last property does.
 */
export function setOption(
  writer: Writer,
  call: SyntaxNode,
  index: number,
  key: string,
  value: string | undefined,
) {
  const list = call.getChild("ArgList");
  if (!list) refuse("Cet appel n'a pas d'arguments à modifier.");
  const args = argumentsOf(call);
  const object = args[index];
  if (object && object.name !== "ObjectExpression") {
    refuse("Ses options ne sont pas écrites telles quelles : modifiez-les dans le code.");
  }
  if (!object) {
    if (value === undefined) return;
    if (args.length < index) refuse("Cet appel n'a pas les arguments attendus.");
    const before = args.at(-1);
    const at = before ? before.to : list.from + 1;
    writer.change(at, at, `${before ? ", " : ""}{ ${key}: ${value} }`);
    return;
  }
  setProperty(writer, object, key, value, () => {
    // Its last property gone: the object goes, and the comma before it.
    const previous = args[index - 1];
    writer.change(previous ? previous.to : object.from, object.to, "");
  });
}

/**
 * Sets a property of an object literal, or takes it off; `emptied` when none would be left. Its
 * key is read as the reader reads it: a name, or a string; a new one is written as `written`.
 * A shorthand `{ key }` is refused as an option written in code, or becomes `key: value` for a
 * value (`fields`: a field, the method or the address of a request). A property alone on its
 * lines goes with them, its comments with it; those of the others stay. A new one goes after
 * the last, under the comments that end its line, which stay with it.
 */
export function setProperty(
  writer: Writer,
  object: SyntaxNode,
  key: string,
  value: string | undefined,
  emptied: () => void,
  { written = key, fields = false }: { written?: string; fields?: boolean } = {},
) {
  const { source } = writer;
  const properties = object.getChildren("Property");
  const existing = properties.find((property) => source.entry(property)?.key === key);
  if (value !== undefined) {
    if (existing) {
      const entry = source.entry(existing);
      if (fields && entry && !entry.colon && !entry.value) {
        writer.change(existing.from, existing.to, `${written}: ${value}`);
        return;
      }
      if (!entry?.value || !entry.colon) refuse(`L'option ${key} n'est pas écrite telle quelle.`);
      writer.change(entry.value.from, entry.value.to, value);
      return;
    }
    const last = properties.at(-1);
    if (!last) {
      writer.change(object.from, object.to, `{ ${written}: ${value} }`);
      return;
    }
    const multiline = source.of(object).includes("\n");
    const after = nextCode(last);
    const trailing = after?.name === "," ? after : null;
    if (multiline) {
      const indent = indentOf(writer.lineAt(last.from).text);
      const line = `\n${indent}${written}: ${value}${trailing ? "," : ""}`;
      const at = trailing ? trailing.to : last.to;
      // The comments after the last property on its line stay with it: the new one goes under.
      const end = commentsEnd(writer, at);
      if (end === undefined) {
        writer.change(at, at, `${trailing ? "" : ","}${line}`);
      } else {
        if (!trailing) writer.change(last.to, last.to, ",");
        writer.change(end, end, line);
      }
    } else {
      writer.change(last.to, last.to, `, ${written}: ${value}`);
    }
    return;
  }
  if (!existing) return;
  if (properties.length === 1) {
    emptied();
    return;
  }
  // Alone on its lines, with its comma: it goes with them and its own comments, not the others'.
  const comma = existing.nextSibling?.name === "," ? existing.nextSibling : null;
  const lines = linesOf(writer, existing, comma?.to);
  if (lines) {
    removeLines(writer, lines.from, lines.to);
    return;
  }
  const index = properties.indexOf(existing);
  const next = properties[index + 1];
  const previous = properties[index - 1];
  if (next) writer.change(existing.from, next.from, "");
  else if (previous) writer.change(previous.to, existing.to, "");
}

/**
 * Where the comments that end the line after `offset` end, when only comments are left on it (a
 * block comment, a `//` comment, or both); undefined when nothing is left, or some code.
 */
function commentsEnd(writer: Writer, offset: number) {
  const line = writer.lineAt(offset);
  let at = offset;
  for (;;) {
    const rest = writer.text.slice(at, line.to);
    const start = at + rest.length - rest.trimStart().length;
    if (start >= line.to) return at === offset ? undefined : at;
    const comment = writer.source.top.resolveInner(start, 1);
    if (!comment.name.endsWith("Comment") || comment.from !== start || comment.to > line.to) {
      return undefined;
    }
    at = comment.to;
  }
}

/** The options of a step: those of its `@Step(…)`, or the third argument of `step(…)`. */
function setStepOption(
  writer: Writer,
  at: number,
  undo: boolean | undefined,
  key: string,
  value: string | undefined,
) {
  const { node, workflow } = writer.partOfKind(
    at,
    undo,
    "step",
    "Ce réglage est celui d'une étape.",
  );
  if (node.calls) {
    refuse("Cette étape est celle d'une fonction : ses réglages sont dans son fichier.");
  }
  if (!node.method) {
    setOption(writer, writer.syntaxAt(at, "CallExpression"), 2, key, value);
    return;
  }
  setOption(writer, writer.stepAt(workflow, node.method).decorator, 0, key, value);
}

/** The status and the message of `throw new WorkflowError(…)`: each written only when given. */
function setFailure(
  writer: Writer,
  at: number,
  status: number | undefined,
  message: string | undefined,
) {
  const thrown = writer.syntaxAt(at, "ThrowStatement").getChild("NewExpression");
  writeFailure(writer, thrown, status, message);
}

/** The status and the message of `new WorkflowError(…)`: each written only when given. */
export function writeFailure(
  writer: Writer,
  thrown: SyntaxNode | null,
  status: number | undefined,
  message: string | undefined,
) {
  const list = thrown?.getChild("ArgList");
  if (!thrown || !list) refuse("Cet échec n'a pas d'arguments.");
  const [code, text] = argumentsOf(thrown);
  if (!code) {
    if (status === undefined) refuse("Cet échec n'a pas de code : donnez-en un avec le message.");
    const written = [String(status), ...(message === undefined ? [] : [quoted(message)])];
    writer.change(list.from + 1, list.from + 1, written.join(", "));
    return;
  }
  if (status !== undefined) writer.change(code.from, code.to, String(status));
  if (message === undefined) return;
  if (text) writer.change(text.from, text.to, quoted(message));
  else writer.change(code.to, code.to, `, ${quoted(message)}`);
}
