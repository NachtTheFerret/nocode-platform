import {
  type Constant,
  conditionInWords,
  constantsOf,
  importedNames,
  type OutlineNode,
  walkOutline,
} from "@repo/element-index";
import { useQueries } from "@tanstack/react-query";
import { createContext, useMemo } from "react";

import { getReadRepositoryFileQueryOptions } from "#src/api/generated/api";

/** A constant a pill of the schemas names (P12 A): its value, its comment, the file it is in. */
export interface NamedConstant extends Constant {
  path: string;
}

/**
 * The constants the pills of a workflow's schemas can name, by the name the file uses, and the way
 * to their declaration. None outside the views of a workflow.
 */
export const ConstantsContext = createContext<{
  constants: ReadonlyMap<string, NamedConstant>;
  open?: ((constant: NamedConstant) => void) | undefined;
}>({ constants: new Map() });

/** A name alone, as a pill holds it when it names nothing more than a constant would. */
export const BARE_NAME = /^[A-Za-z_$][\w$]*$/;

/** The names the schemas show alone in a pill: those a constant's value can follow. */
function bareNamesIn(outline: readonly OutlineNode[]) {
  const names = new Set<string>();
  const add = (code: string | undefined) => {
    if (code !== undefined && BARE_NAME.test(code)) names.add(code);
  };
  walkOutline([...outline], (node) => {
    if (node.kind === "if") {
      for (const piece of conditionInWords(node.condition)) if (piece.code) add(piece.text);
    } else if (node.kind === "for") {
      if (node.while === undefined) add(node.over);
      else for (const piece of conditionInWords(node.while)) if (piece.code) add(piece.text);
    } else if (node.kind === "return") add(node.value);
    else if (node.kind === "step") add(node.skipWith);
  });
  return names;
}

/**
 * The simple constants of a workflow's file, and those it imports from a file of the project that
 * a pill names: that file is read from the branch, as committed. A name the file declares wins
 * over one imported, as in the code.
 */
export function useConstants({
  projectId,
  branch,
  path,
  outline,
}: {
  projectId: string;
  branch: string;
  path: string;
  outline: { text: string; nodes: readonly OutlineNode[] } | undefined;
}) {
  const own = useMemo(() => (outline ? constantsOf(outline.text) : []), [outline]);
  const wanted = useMemo(() => {
    if (!outline) return [];
    const shown = bareNamesIn(outline.nodes);
    const declared = new Set(own.map((constant) => constant.name));
    return importedNames(path, outline.text).filter(
      (name) => name.file !== undefined && shown.has(name.local) && !declared.has(name.local),
    );
  }, [outline, own, path]);
  const files = [...new Set(wanted.map((name) => `${name.file}.ts`))];
  const read = useQueries({
    queries: files.map((file) =>
      getReadRepositoryFileQueryOptions(
        projectId,
        { branch, path: file },
        { query: { staleTime: 30_000, retry: false } },
      ),
    ),
  });
  // A file not read, or not text, has no constant to give.
  const texts = read.map((query) => query.data?.content ?? undefined);
  // The texts read, as a key: `read` is a new list at each render.
  const key = texts.join("\u0000");
  return useMemo(() => {
    const constants = new Map<string, NamedConstant>();
    for (const name of wanted) {
      const at = files.indexOf(`${name.file}.ts`);
      const text = texts[at];
      if (text === undefined) continue;
      const found = constantsOf(text).find(
        (constant) => constant.exported && constant.name === name.imported,
      );
      if (found) constants.set(name.local, { ...found, path: files[at]! });
    }
    for (const constant of own) constants.set(constant.name, { ...constant, path });
    return constants;
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `files` and `texts` follow `wanted` and `key`
  }, [own, wanted, key, path]);
}
