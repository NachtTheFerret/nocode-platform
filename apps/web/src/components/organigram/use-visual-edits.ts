import {
  applyChanges,
  type Edit,
  type EditResult,
  editWorkflow,
  type NewPart,
  type OutlineNode,
  type PartPlace,
  readFile,
  type TextChange,
} from "@repo/element-index";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import { formatRepositoryFile } from "#src/api/generated/api";
import type { FileEditorHandle } from "#src/components/file-editor";
import { errorMessage } from "#src/components/form";
import {
  atPlace,
  findChosen,
  nodeId,
  partAt,
  type PartRef,
  refOf,
  unkeyed,
} from "#src/components/organigram/outline-words";
import { type MakeEdit, WRITE_FAILED } from "#src/components/organigram/part-settings";
import { announce } from "#src/lib/announce";
import { fileName } from "#src/lib/files";

// The visual edits of a workflow (ADR 0019, revised 2026-11-25): the part whose drawer is open,
// the part being added, and the edits themselves, one at a time, each carried over those that
// landed since its part was read.

const NOT_READ = "Le fichier se lit encore : réessayez dans un instant.";
const STILL_CHANGING = "Le code change encore : réessayez dans un instant.";
const CHANGED_MEANWHILE = "Le code a changé pendant la modification : réessayez.";
const GONE = "Cette partie n'est plus dans le code : il a changé depuis.";

/** Where an offset of the text before an edit is in the text after; undefined: it went. */
export type OffsetMap = (offset: number) => number | undefined;

/**
 * Through the writer's changes, which do not overlap: an offset in a replaced range went with it,
 * one where something is inserted moves after what is inserted.
 */
export function throughChanges(changes: readonly TextChange[]): OffsetMap {
  return (offset) => {
    let delta = 0;
    for (const change of changes) {
      if (change.to <= offset) delta += change.insert.length - (change.to - change.from);
      else if (change.from <= offset) return undefined;
    }
    return offset + delta;
  };
}

/**
 * Through a change known only by its two texts (the formatter's): what they share at the start
 * stays, what they share at the end moves by the difference, what is between went.
 */
export function throughText(before: string, after: string): OffsetMap {
  if (before === after) return (offset) => offset;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    start += 1;
  }
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1;
  }
  const endInBefore = before.length - end;
  const delta = after.length - before.length;
  return (offset) => (offset < start ? offset : offset >= endInBefore ? offset + delta : undefined);
}

/** The outline of the workflow of a text, as the pane reads it. */
function outlineOf(path: string, text: string): OutlineNode[] | undefined {
  const workflow = readFile(path, text).elements.find((element) => element.kind === "workflow");
  return workflow?.kind === "workflow" ? workflow.outline : undefined;
}

/**
 * Through the formatter's change: as `throughText`, and where that loses an offset, the part that
 * starts there is found again by its ref in the formatted text. The formatter changes no part, so
 * each keeps its place in the outline; an offset where no part starts went.
 */
export function throughFormat(path: string, before: string, after: string): OffsetMap {
  const byText = throughText(before, after);
  // Read only when an offset is lost: most formats change nothing around the parts.
  let outlines: { before?: OutlineNode[]; after?: OutlineNode[] } | undefined;
  return (offset) => {
    const moved = byText(offset);
    if (moved !== undefined) return moved;
    outlines ??= { before: outlineOf(path, before), after: outlineOf(path, after) };
    const was = outlines.before;
    const part = was && partAt(was, offset);
    if (!part || !outlines.after) return undefined;
    return atPlace(outlines.after, refOf(was, part))?.at.from;
  };
}

/** An edit that landed: the text it was made in, the text it left, and how offsets moved. */
export interface Landed {
  base: string;
  next: string;
  map: OffsetMap;
}

/**
 * How the offsets of a text an edit was read in move to the text the editor has now, through the
 * edits that landed since; undefined when something else changed it (typing, a reading).
 */
export function carry(
  landed: readonly Landed[],
  readIn: string,
  now: string,
): OffsetMap | undefined {
  if (readIn === now) return (offset) => offset;
  const from = landed.findLastIndex((step) => step.base === readIn);
  if (from < 0) return undefined;
  const chain = landed.slice(from);
  if (chain.some((step, index) => index > 0 && step.base !== chain[index - 1]?.next)) {
    return undefined;
  }
  if (chain.at(-1)?.next !== now) return undefined;
  return (offset) =>
    chain.reduce<number | undefined>(
      (moved, step) => (moved === undefined ? undefined : step.map(moved)),
      offset,
    );
}

/** An edit whose offsets are moved; undefined when its part went. */
export function moveEdit(edit: Edit, map: OffsetMap): Edit | undefined {
  // A workflow is named by its place among those of its file, which an edit does not move.
  if ("workflow" in edit) return edit;
  if (edit.kind !== "insert") {
    const at = map(edit.at);
    return at === undefined ? undefined : { ...edit, at };
  }
  const { place } = edit;
  if ("after" in place) {
    const after = map(place.after);
    return after === undefined ? undefined : { ...edit, place: { ...place, after } };
  }
  if ("first" in place && typeof place.first === "number") {
    const first = map(place.first);
    return first === undefined ? undefined : { ...edit, place: { ...place, first } };
  }
  return edit;
}

/** Whether two refs name the same part of the same reading. */
const samePart = (one: PartRef, other: PartRef) =>
  one.id === other.id && one.path.join() === other.path.join();

/** Where the dialog adds a part: next to a part, found again when it is sent, or at the end. */
interface Adding {
  where: string;
  anchor?: PartRef;
  place: (node: OutlineNode | undefined) => PartPlace;
}

/**
 * The visual edits of the workflow a pane shows: the part chosen (its `serial` changes only when
 * another is chosen, so its drawer starts afresh), the part being added, and `edit`, which writes
 * one edit at a time in the editor, as typing would. An edit that lands once the pane is gone (the
 * file or the branch changed) is saved in its draft, and said; one that fails then is said too.
 */
export function useVisualEdits({
  projectId,
  branch,
  path,
  outline,
  editor,
  readOnly,
  locked,
  saveDetached,
}: {
  projectId: string;
  branch: string;
  path: string;
  /** The outline as last read, and the text it was read in. */
  outline: { text: string; nodes: OutlineNode[] } | undefined;
  editor: RefObject<FileEditorHandle | null>;
  /** Why the file is read only here; nothing is written then. */
  readOnly: string | undefined;
  /** A merge on its way: nothing is written until it ends, the views kept as they are. */
  locked: boolean;
  /** Saves a text as the draft of the file once the pane is gone. */
  saveDetached: (text: string) => void;
}) {
  const [chosenRef, setChosenRef] = useState<PartRef & { serial: number }>();
  const serial = useRef(0);
  // The text an edit renamed a part in: the chosen part is then found by its place once.
  const [renamedIn, setRenamedIn] = useState<string>();
  const [adding, setAdding] = useState<Adding>();
  const nodes = outline?.nodes;
  const chosen =
    nodes && chosenRef
      ? findChosen(nodes, chosenRef, unkeyed(chosenRef) || outline?.text === renamedIn)
      : undefined;
  // Each reading: the chosen part as it is known now, or none when it is gone.
  if (nodes && chosenRef) {
    if (!chosen) setChosenRef(undefined);
    else {
      const now = refOf(nodes, chosen);
      if (!samePart(now, chosenRef)) {
        setChosenRef({ ...now, serial: chosenRef.serial });
        // The dialog opened from its drawer adds next to it: a rename its click left lands after.
        if (adding?.anchor && samePart(adding.anchor, chosenRef)) {
          setAdding({ ...adding, anchor: now });
        }
      }
    }
  }
  // What the formatter said of the last edit, written as the writer wrote it.
  const [notice, setNotice] = useState<string>();

  const pick = (node: OutlineNode | undefined) => {
    setNotice(undefined);
    serial.current += 1;
    setChosenRef(node && nodes ? { ...refOf(nodes, node), serial: serial.current } : undefined);
  };
  const choose = (node: OutlineNode) =>
    pick(chosen && nodeId(chosen) === nodeId(node) ? undefined : node);
  const close = () => pick(undefined);

  const [addOpen, setAddOpen] = useState(false);
  const startAdding = (next: Adding) => {
    setAdding(next);
    setAddOpen(true);
  };
  const add = (node: OutlineNode, place: (node: OutlineNode) => PartPlace, where: string) => {
    if (!nodes) return;
    startAdding({
      where,
      anchor: refOf(nodes, node),
      place: (found) => place(found ?? node),
    });
  };
  const addAtEnd =
    readOnly === undefined
      ? () => startAdding({ where: "À la fin du workflow.", place: () => ({ last: "run" }) })
      : undefined;
  const stopAdding = () => setAddOpen(false);

  // One edit at a time; each runs once the one before it has landed.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const landed = useRef<Landed[]>([]);
  // The text saved as the draft once the pane is gone: the edits after it start from it.
  const detached = useRef<string | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const latest = useRef({ saveDetached });
  useEffect(() => {
    latest.current = { saveDetached };
  });
  // The lock as it is when an edit is asked: a late write (a pause, a queued commit) holds the
  // `edit` of an older render. Set in the commit that locks, before the merge reads what waits.
  const lockedNow = useRef(locked);
  useLayoutEffect(() => {
    lockedNow.current = locked;
  });
  const [inFlight, setInFlight] = useState(0);

  const write = async (asked: Edit, readIn: string | undefined): Promise<string | undefined> => {
    const handle = editor.current;
    if (!handle || readIn === undefined) return NOT_READ;
    const text = detached.current ?? handle.text();
    const map = carry(landed.current, readIn, text);
    if (!map) return STILL_CHANGING;
    const edit = moveEdit(asked, map);
    if (!edit) return GONE;
    let result: EditResult;
    try {
      result = editWorkflow(path, text, edit);
    } catch (error) {
      console.error(error);
      return WRITE_FAILED;
    }
    if ("refused" in result) return result.refused;
    const { changes } = result;
    const written = applyChanges(text, changes);
    let next = written;
    let unformatted: string | undefined;
    try {
      next = (await formatRepositoryFile(projectId, { branch, path, content: written })).content;
    } catch (error) {
      // A file the formatter cannot read: the writer's code parses, so it did not before the edit
      // (an error of its own, the settings of the branch). Written as it is, and said. With no
      // formatter to be had, it is written as it is, which the code reads alike.
      const failed = error as Error & { status?: number; info?: { problem?: string } };
      if (failed.status === 400 && failed.info?.problem === "invalid") {
        unformatted = errorMessage(failed);
      }
    }
    if ((detached.current ?? handle.text()) !== text) return CHANGED_MEANWHILE;
    const byWriter = throughChanges(changes);
    const byFormatter = throughFormat(path, written, next);
    landed.current = [
      ...landed.current.slice(-7),
      {
        base: text,
        next,
        map: (offset) => {
          const moved = byWriter(offset);
          return moved === undefined ? undefined : byFormatter(moved);
        },
      },
    ];
    if (!mounted.current) {
      detached.current = next;
      latest.current.saveDetached(next);
      announce(`Modification enregistrée dans le brouillon de ${fileName(path)}.`);
      return undefined;
    }
    if (edit.kind === "rename") setRenamedIn(next);
    setNotice(unformatted === undefined ? undefined : `Écrit sans mise en forme. ${unformatted}`);
    handle.replace(next);
    return undefined;
  };

  const edit: MakeEdit = (asked) => {
    const reason = readOnly ?? (lockedNow.current ? "une fusion est en cours" : undefined);
    if (reason !== undefined) return Promise.resolve(`Lecture seule : ${reason}.`);
    // The text its offsets were read in: that of the outline of this render, as its drawer's.
    const readIn = outline?.text;
    const shownSerial = chosenRef?.serial;
    setInFlight((count) => count + 1);
    const run = chain.current.then(() => write(asked, readIn));
    chain.current = run.catch(() => undefined);
    // Once the pane is gone, no field is there to say why: said as a landed edit is.
    const failed = (why: string) => {
      if (!mounted.current) {
        announce(`Une modification de ${fileName(path)} n'a pas pu s'écrire : ${why}`);
      }
      return why;
    };
    return run
      .then(
        (why) => {
          if (why !== undefined) return failed(why);
          // A part removed: its drawer closes, unless another was chosen meanwhile.
          if (asked.kind === "remove") {
            setChosenRef((now) => (now?.serial === shownSerial ? undefined : now));
          }
          return why;
        },
        (error: unknown) => {
          console.error(error);
          return failed(WRITE_FAILED);
        },
      )
      .finally(() => setInFlight((count) => count - 1));
  };

  /** Adds the part where the dialog was opened for, found again in the latest reading. */
  const submitAdd = (part: NewPart): Promise<string | undefined> => {
    if (!adding || !nodes) return Promise.resolve(NOT_READ);
    const anchor = adding.anchor && findChosen(nodes, adding.anchor);
    if (adding.anchor && !anchor) return Promise.resolve(GONE);
    return edit({ kind: "insert", place: adding.place(anchor), part });
  };

  return {
    chosen,
    /** Changes only when another part is chosen: its drawer is drawn afresh. */
    serial: chosenRef?.serial,
    choose,
    close,
    edit,
    /** An edit is on its way. */
    editing: inFlight > 0,
    /**
     * Once the edits asked so far have landed, or failed, and those the fields queued behind them:
     * a field gives what it held behind an edit on its way once that edit lands.
     */
    settled: async () => {
      for (let last: Promise<unknown> | undefined; last !== chain.current;) {
        last = chain.current;
        await last;
        // A field gives what it held in the microtasks after the edit before it lands.
        await new Promise((resolve) => setTimeout(resolve));
      }
    },
    /** What the formatter said of the last edit, written without it. */
    notice,
    /** Where the dialog adds a part, kept while it closes. */
    adding: adding && { where: adding.where, open: addOpen },
    add,
    addAtEnd,
    stopAdding,
    submitAdd,
  };
}
