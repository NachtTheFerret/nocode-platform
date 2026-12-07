import type { SyntaxNode } from "@lezer/common";

import { indentOf, refuse, type Writer } from "./edit-writer";
import { children, parseErrors, Source } from "./syntax";
import type { Location } from "./types";

// The code of a block of code, read and typed in its drawer (lot 8 of the big test): the
// statements the reader recognises as no part, shown without the indentation of their block and
// written back with it. A line that starts inside a template keeps its own: its spaces are text.

/** What wraps typed code to read it as the body of a function. */
const BEFORE = "async function body() {\n";
const AFTER = "\n}";

/** Whether a line that starts at `offset` starts inside a template, not in what it puts in. */
function inTemplate(source: Source, offset: number) {
  for (let node: SyntaxNode | null = source.top.resolveInner(offset, 1); node; node = node.parent) {
    if (node.name === "Interpolation") return false;
    if (node.name === "TemplateString") return node.from < offset;
  }
  return false;
}

/** The offsets where the lines of a text start, the first one aside. */
function lineStarts(text: string, from = 0) {
  const starts: number[] = [];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
    starts.push(from + at + 1);
  }
  return starts;
}

/**
 * The code of a block, as its drawer shows it: its lines without the indentation of the line it
 * starts on, those inside a template aside.
 */
export function blockCode(text: string, at: Location): string {
  const source = new Source(text);
  const indent = indentOf(text.slice(text.lastIndexOf("\n", at.from - 1) + 1, at.from));
  const code = text.slice(at.from, at.to);
  if (indent === "") return code;
  const lines = code.split("\n");
  return lines
    .map((line, index) => {
      if (index === 0) return line;
      const start = lineStarts(code, at.from)[index - 1]!;
      return !inTemplate(source, start) && line.startsWith(indent)
        ? line.slice(indent.length)
        : line;
    })
    .join("\n");
}

/** What a refusal of typed code says, by what it is typed for. */
interface CodeWords {
  /** Nothing typed. */
  empty: string;
  /** A brace that closes what it goes in. */
  out: string;
}

const BLOCK_WORDS: CodeWords = {
  empty: "Un bloc de code ne peut pas être vide : supprimez-le.",
  out: "Ce code sort de son bloc (une accolade le ferme) : écrivez-le dans la vue Code.",
};

/**
 * Writes the code typed for a block in its place, at the indentation of the block. Refused as
 * `indented` says; empty, the block is removed, not emptied.
 */
export function replaceCode(writer: Writer, at: number, typed: string) {
  const { node } = writer.partOfKind(
    at,
    undefined,
    "code",
    "Cette partie n'est pas un bloc de code.",
  );
  const indent = indentOf(writer.lineAt(node.at.from).text);
  writer.change(node.at.from, node.at.to, indented(typed, indent, BLOCK_WORDS));
}

/**
 * Code typed for statements, its lines at the indentation `indent` but the first (it goes where
 * the statements start): the blank lines around it and the indentation all its lines share taken
 * off. Refused when it is empty, when it is not statements alone (a brace that closes what it
 * goes in), or when it does not read.
 */
function indented(typed: string, indent: string, words: CodeWords): string {
  const lines = typed.replaceAll("\r\n", "\n").split("\n");
  while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
  while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
  if (lines.length === 0) refuse(words.empty);
  const code = lines.join("\n");
  const wrapped = new Source(BEFORE + code + AFTER);
  if (parseErrors(wrapped) > 0) {
    refuse("Ce code ne se lit pas : corrigez-le, ou écrivez-le dans la vue Code.");
  }
  const top = children(wrapped.top);
  if (top.length !== 1 || top[0]!.to !== wrapped.text.length) refuse(words.out);
  // The lines inside a template keep their spaces: they are text.
  const starts = [0, ...lineStarts(code)];
  const outside = lines.map(
    (line, index) => index === 0 || !inTemplate(wrapped, BEFORE.length + starts[index]!),
  );
  const shared = lines
    .filter((line, index) => outside[index] && line.trim() !== "")
    .map(indentOf)
    .reduce((common, own) => {
      let length = 0;
      while (length < common.length && common[length] === own[length]) length += 1;
      return common.slice(0, length);
    });
  return lines
    .map((line, index) => {
      if (!outside[index]) return line;
      const own = line.slice(shared.length);
      if (index === 0) return own;
      return own.trim() === "" ? "" : indent + own;
    })
    .join("\n");
}
