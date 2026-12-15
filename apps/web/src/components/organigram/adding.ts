import type { OutlineNode, PartPlace } from "@repo/element-index";

import { describe } from "#src/components/organigram/outline-words";
import { i18n } from "#src/i18n/i18n";

// Where the pile and the organigramme add a part (P8 of the big test): first in a list, after
// each of its parts, or in the place of a list with none; each said in words, as the drawer says
// it, and opening the menu that adds a part there.

type Branch = Extract<PartPlace, { first: number }>["branch"];

/** What opens the menu that adds a part, at the button that opens it, the place said in words. */
export interface Adds {
  /** Next to a part, or first in a part of its block: found again when the part is added. */
  near: (
    node: OutlineNode,
    place: (found: OutlineNode) => PartPlace,
    where: string,
    opener: HTMLElement,
  ) => void;
  /** First in `run`, or last, before the return or the failure that ends it. */
  inRun: (place: "first" | "last", where: string, opener: HTMLElement) => void;
}

/**
 * The list a part is in, for what is added first in it: `run`, a part of a block, or none (what
 * undoes a step, which goes only in the code).
 */
export type Into =
  | { run: true }
  | { block: OutlineNode; branch?: Branch; label: string }
  | undefined;

/** A place where a part can be added: in words, and what opens the menu there. */
export interface AddPlace {
  where: string;
  /** The name of its button: « Ajouter une partie après label ». */
  label: string;
  open: (opener: HTMLElement) => void;
}

/** Nothing runs after a return or a failure: no part is added after it. */
export const ends = (node: OutlineNode) => node.kind === "return" || node.kind === "fail";

/** First in a list: in `run`, or in a part of a block (« dans Sinon de late »). */
export function firstIn(into: Into, adds: Adds | undefined): AddPlace | undefined {
  if (!adds || !into) return undefined;
  if ("run" in into) {
    const where = i18n.t("parts:place.start");
    return {
      where,
      label: i18n.t("parts:place.add", { where }),
      open: (opener) => adds.inRun("first", where, opener),
    };
  }
  const { block, branch, label } = into;
  const where = i18n.t("parts:place.inBlock", { place: label, name: describe(block).title });
  return {
    where,
    label: i18n.t("parts:place.add", { where }),
    open: (opener) =>
      adds.near(
        block,
        (found) => ({ first: found.at.from, ...(branch ? { branch } : {}) }),
        where,
        opener,
      ),
  };
}

/**
 * After the part at `index` of a list: none after a return or a failure; in `run`, the last before
 * what ends it adds at its end, before what ends it.
 */
export function afterIn(
  nodes: OutlineNode[],
  index: number,
  into: Into,
  adds: Adds | undefined,
): AddPlace | undefined {
  const node = nodes[index];
  if (!adds || !into || !node || ends(node)) return undefined;
  if ("run" in into && nodes.slice(index + 1).every(ends)) {
    const where = i18n.t("parts:place.end");
    return {
      where,
      label: i18n.t("parts:place.add", { where }),
      open: (opener) => adds.inRun("last", where, opener),
    };
  }
  const where = i18n.t("parts:place.after", { name: describe(node).title });
  return {
    where,
    label: i18n.t("parts:place.add", { where }),
    open: (opener) => adds.near(node, (found) => ({ after: found.at.from }), where, opener),
  };
}

/**
 * The words of the button in the place of a list with no part, and its name, which holds them:
 * « Ajouter une partie », « Ajouter dans Sinon ».
 */
export function emptyIn(into: Exclude<Into, undefined>, place: AddPlace) {
  return "run" in into
    ? { text: i18n.t("parts:place.addOne"), label: place.label }
    : {
        text: i18n.t("parts:place.addIn", { where: into.label }),
        label: i18n.t("parts:place.addIn", { where: place.where }),
      };
}
