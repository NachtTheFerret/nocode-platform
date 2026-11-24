import { foldedRanges } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  gutterLineClass,
  layer,
  type LayerMarker,
} from "@codemirror/view";
import type { OutlineNode } from "@repo/element-index";

import { describe, keyOfCondition, nodeId } from "#src/components/organigram/outline-words";

// The frames of the steps in the code of a workflow (V2-code): each part `run` calls is framed, its
// key and its type at the right of its first line, frames inside frames as the blocks are. The
// frame the caret is in is the accent's, and the method of its step is lit.

/** The outline of the workflow a file declares, and the text it was read in. */
export interface FramedOutline {
  text: string;
  nodes: OutlineNode[];
}

/** One frame: its lines, in the document as it is now. */
export interface Frame {
  id: string;
  label: string;
  /** The start of its first line, the end of its last one. */
  from: number;
  to: number;
  /** The lines of its method, for a step written as one. */
  method: { from: number; to: number } | undefined;
}

interface Frames {
  frames: readonly Frame[];
  /** The innermost frame the caret is in. */
  active: string | undefined;
  decorations: DecorationSet;
  gutter: RangeSet<GutterMarker>;
}

/** The room each frame takes over and under its lines, in pixels. */
const GAP = 6;
/** How far a frame stands out of its code, and in from the frame around it. */
const INSET = 6;
/** The most spacings of one line the theme has a class for. */
const MOST = 6;

/** The outline read from the text the editor shows: its frames are drawn once the text is its. */
export const setOutline = StateEffect.define<FramedOutline | undefined>();

/** What the frame of a part says: its key and its type, as the organigramme does. */
export function frameLabel(node: OutlineNode): string {
  const { type, title, detail } = describe(node);
  switch (node.kind) {
    case "step":
    case "sleep":
    case "wait":
    case "group":
      return `${title} · ${type}`;
    case "if": {
      const key = keyOfCondition(node);
      return key === undefined ? type : `${key} · ${type}`;
    }
    case "emit":
      return detail ? `${detail} · ${type}` : type;
    case "rollback":
      return title;
    default:
      return type;
  }
}

/**
 * The frames of an outline, outer first: each part but code, on its lines. A line frames one part:
 * a second one that starts on it (`return this.price(2)`, a step in a condition) is in the first.
 * What undoes a step is a method of its own: it is not framed where run calls the step.
 */
export function framesOf(nodes: OutlineNode[], doc: Text): Frame[] {
  const frames: Frame[] = [];
  const startLines = new Set<number>();
  const line = (number: number) => doc.line(Math.min(Math.max(number, 1), doc.lines));
  const visit = (node: OutlineNode) => {
    if (node.kind !== "code" && !startLines.has(node.at.line)) {
      startLines.add(node.at.line);
      frames.push({
        id: nodeId(node),
        label: frameLabel(node),
        from: line(node.at.line).from,
        to: line(node.at.endLine).to,
        method:
          node.kind === "step" && node.method
            ? { from: line(node.method.line).from, to: line(node.method.endLine).to }
            : undefined,
      });
    }
    switch (node.kind) {
      case "group":
      case "for":
        node.body.forEach(visit);
        break;
      case "try":
        [...node.try, ...node.catch, ...node.finally].forEach(visit);
        break;
      case "if":
        [...node.checks, ...node.whenTrue, ...node.whenFalse].forEach(visit);
        break;
      default:
        break;
    }
  };
  nodes.forEach(visit);
  return frames;
}

/** The innermost frame a position is in: the one that starts last. */
function frameAt(frames: readonly Frame[], position: number) {
  let found: Frame | undefined;
  for (const frame of frames) {
    if (frame.from <= position && position <= frame.to && (!found || frame.from > found.from)) {
      found = frame;
    }
  }
  return found?.id;
}

/** The class a gutter element of a spaced line takes, so its number sits by its code. */
class LineClass extends GutterMarker {
  override elementClass: string;
  constructor(elementClass: string) {
    super();
    this.elementClass = elementClass;
  }
  override eq(other: GutterMarker) {
    return other instanceof LineClass && other.elementClass === this.elementClass;
  }
}

/** The room of each line a frame starts or ends on, and the lines of the method lit. */
function decorate(state: EditorState, frames: readonly Frame[], active: string | undefined) {
  const { doc } = state;
  const classes = new Map<number, string[]>();
  const add = (number: number, name: string) => {
    const list = classes.get(number) ?? [];
    list.push(name);
    classes.set(number, list);
  };
  const starts = new Map<number, number>();
  const ends = new Map<number, number>();
  for (const frame of frames) {
    const first = doc.lineAt(frame.from).number;
    const last = doc.lineAt(frame.to).number;
    starts.set(first, (starts.get(first) ?? 0) + 1);
    ends.set(last, (ends.get(last) ?? 0) + 1);
  }
  for (const [number, count] of starts) add(number, `cm-frame-top-${Math.min(count, MOST)}`);
  for (const [number, count] of ends) add(number, `cm-frame-bottom-${Math.min(count, MOST)}`);
  const method = frames.find((frame) => frame.id === active)?.method;
  if (method) {
    const first = doc.lineAt(method.from).number;
    const last = doc.lineAt(Math.min(method.to, doc.length)).number;
    for (let number = first; number <= last; number++) add(number, "cm-frame-method");
  }
  const lines = new RangeSetBuilder<Decoration>();
  const gutter = new RangeSetBuilder<GutterMarker>();
  for (const number of [...classes.keys()].toSorted((a, b) => a - b)) {
    const name = (classes.get(number) ?? []).join(" ");
    const { from } = doc.line(number);
    lines.add(from, from, Decoration.line({ class: name }));
    gutter.add(from, from, new LineClass(name));
  }
  return { decorations: lines.finish(), gutter: gutter.finish() };
}

const framesField = StateField.define<Frames>({
  create: () => ({
    frames: [],
    active: undefined,
    decorations: Decoration.none,
    gutter: RangeSet.empty,
  }),
  update(value, transaction) {
    let { frames } = value;
    if (transaction.docChanged && frames.length > 0) {
      // Typed since the last reading: the frames follow the text until the next one.
      const { changes } = transaction;
      frames = frames
        .map((frame) => ({
          ...frame,
          from: changes.mapPos(frame.from, 1),
          to: changes.mapPos(frame.to, -1),
          method: frame.method && {
            from: changes.mapPos(frame.method.from, 1),
            to: changes.mapPos(frame.method.to, -1),
          },
        }))
        .filter((frame) => frame.from <= frame.to);
    }
    for (const effect of transaction.effects) {
      if (!effect.is(setOutline)) continue;
      if (effect.value === undefined) frames = [];
      // A reading of an older text: its places are not those of this one, the next one will be.
      else if (effect.value.text === transaction.state.doc.toString()) {
        frames = framesOf(effect.value.nodes, transaction.state.doc);
      }
    }
    const active = frameAt(frames, transaction.state.selection.main.head);
    if (frames === value.frames && active === value.active) return value;
    return { frames, active, ...decorate(transaction.state, frames, active) };
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    gutterLineClass.from(field, (value) => value.gutter),
  ],
});

/** A frame drawn under the code, its label at the right of its first line. */
class FrameMarker implements LayerMarker {
  constructor(
    readonly left: number,
    readonly top: number,
    readonly width: number,
    readonly height: number,
    readonly label: string | undefined,
    readonly labelTop: number,
    readonly lineHeight: number,
    readonly active: boolean,
  ) {}

  eq(other: LayerMarker): boolean {
    return (
      other instanceof FrameMarker &&
      other.left === this.left &&
      other.top === this.top &&
      other.width === this.width &&
      other.height === this.height &&
      other.label === this.label &&
      other.labelTop === this.labelTop &&
      other.lineHeight === this.lineHeight &&
      other.active === this.active
    );
  }

  draw() {
    const box = document.createElement("div");
    box.className = this.active ? "cm-step-frame cm-step-frame-active" : "cm-step-frame";
    Object.assign(box.style, {
      left: `${this.left}px`,
      top: `${this.top}px`,
      width: `${this.width}px`,
      height: `${this.height}px`,
    });
    if (this.label !== undefined) {
      const label = document.createElement("span");
      label.className = "cm-step-frame-label";
      label.textContent = this.label;
      Object.assign(label.style, {
        top: `${this.labelTop}px`,
        height: `${this.lineHeight}px`,
        lineHeight: `${this.lineHeight}px`,
      });
      box.append(label);
    }
    return box;
  }
}

/** The columns of a line's indentation, tabs as the editor sets them. */
function indentation(text: string, tabSize: number) {
  let columns = 0;
  for (const character of text) {
    if (character === " ") columns += 1;
    else if (character === "\t") columns += tabSize - (columns % tabSize);
    else break;
  }
  return columns;
}

/** About how wide a label is: 11 px of mono, and its padding. */
const labelWidth = (label: string) => label.length * 6.7 + 16;

const framesLayer = layer({
  above: false,
  class: "cm-step-frames",
  update: (update) =>
    update.startState.field(framesField, false) !== update.state.field(framesField, false) ||
    update.viewportChanged,
  markers(view) {
    const value = view.state.field(framesField, false);
    if (!value || value.frames.length === 0) return [];
    const { doc, tabSize } = view.state;
    const { from: shownFrom, to: shownTo } = view.viewport;
    // Where the layer starts: the scroller, scrolled (as the layers of CodeMirror place theirs).
    const scroller = view.scrollDOM.getBoundingClientRect();
    const base = {
      left: scroller.left - view.scrollDOM.scrollLeft,
      top: scroller.top - view.scrollDOM.scrollTop,
    };
    const lineStart = view.coordsAtPos(doc.lineAt(shownFrom).from);
    if (!lineStart) return [];
    // The frames end where the editor does, unscrolled: a line longer than that goes past them,
    // and their labels stay in sight.
    const right = view.scrollDOM.clientWidth - INSET;
    // A frame that starts in folded code is out of sight; one whose end is folded ends on its first
    // line, where the fold shows.
    const folded: { from: number; to: number }[] = [];
    foldedRanges(view.state).between(0, doc.length, (from, to) => {
      folded.push({ from, to });
    });
    const markers: LayerMarker[] = [];
    for (const frame of value.frames) {
      if (frame.to < shownFrom || frame.from > shownTo) continue;
      if (folded.some((range) => range.from < frame.from && frame.from <= range.to)) continue;
      const first = doc.lineAt(frame.from);
      const last = doc.lineAt(frame.to);
      const around = value.frames.filter(
        (other) => other.from < frame.from && other.to >= frame.to,
      ).length;
      // The frames inside it that end on its last line: their borders come first.
      const endingInside = value.frames.filter(
        (other) => other.from > frame.from && doc.lineAt(other.to).number === last.number,
      ).length;
      const top = view.documentTop + view.lineBlockAt(first.from).top - base.top + 1;
      const bottom =
        view.documentTop + view.lineBlockAt(last.from).bottom - base.top - 1 - endingInside * GAP;
      const left =
        lineStart.left -
        base.left +
        indentation(first.text, tabSize) * view.defaultCharacterWidth -
        INSET;
      const width = right - around * INSET - left;
      if (width <= 0 || bottom <= top) continue;
      // The label, where the code of its first line leaves it room.
      const end = first.from >= shownFrom ? view.coordsAtPos(first.to, -1) : null;
      const shownLabel =
        end && end.right - base.left + 16 < left + width - labelWidth(frame.label)
          ? frame.label
          : undefined;
      markers.push(
        new FrameMarker(
          left,
          top,
          width,
          bottom - top,
          shownLabel,
          // The code of the first line starts a gap under the line's top, the frame one pixel.
          GAP - 2,
          view.defaultLineHeight,
          frame.id === value.active,
        ),
      );
    }
    return markers;
  },
});

const spacing = Object.fromEntries(
  Array.from({ length: MOST }, (_, index) => index + 1).flatMap((count) => [
    [`.cm-line.cm-frame-top-${count}`, { paddingTop: `${count * GAP}px` }],
    [`.cm-line.cm-frame-bottom-${count}`, { paddingBottom: `${count * GAP}px` }],
    [`.cm-gutters .cm-gutterElement.cm-frame-top-${count}`, { paddingTop: `${count * GAP}px` }],
    [
      `.cm-gutters .cm-gutterElement.cm-frame-bottom-${count}`,
      { paddingBottom: `${count * GAP}px` },
    ],
  ]),
);

const frameTheme = EditorView.theme({
  ...spacing,
  ".cm-step-frame": {
    border: "1px solid color-mix(in oklch, var(--node-border) 75%, transparent)",
    borderRadius: "6px",
    backgroundColor: "color-mix(in oklch, var(--foreground) 2.5%, transparent)",
  },
  ".cm-step-frame-active": {
    borderColor: "var(--primary)",
    backgroundColor: "color-mix(in oklch, var(--primary) 6%, transparent)",
  },
  ".cm-step-frame-label": {
    position: "absolute",
    right: "8px",
    fontFamily: "var(--font-mono)",
    fontSize: "11px",
    whiteSpace: "nowrap",
    color: "var(--muted-foreground)",
  },
  ".cm-step-frame-active .cm-step-frame-label": { color: "var(--primary)" },
  ".cm-line.cm-frame-method": {
    backgroundColor: "color-mix(in oklch, var(--primary) 12%, transparent)",
  },
  ".cm-gutters .cm-gutterElement.cm-frame-method": {
    backgroundColor: "color-mix(in oklch, var(--primary) 12%, transparent)",
    color: "var(--foreground)",
  },
});

/** The frames of the steps of a workflow in its code: give them its outline with `setOutline`. */
export function stepFrames(): Extension {
  return [framesField, framesLayer, frameTheme];
}
