import { Code } from "lucide-react";
import {
  type ChangeEvent,
  type ComponentProps,
  type CompositionEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { CodeTokens } from "#src/components/code-text";
import {
  type Complete,
  type ExpressionItem,
  TRIGGERS,
  wordStart,
} from "#src/components/organigram/expression-completion";
import { KindChip, Matched } from "#src/components/ui/completion";
import { menuItem } from "#src/components/ui/menu";
import { textLink } from "#src/components/ui/text-link";
import { STATUS_TEXT } from "#src/components/use-language-server";
import { announce } from "#src/lib/announce";
import { placeUnder } from "#src/lib/text-offset";
import { cn } from "#src/lib/utils";

// The field of an expression in the drawer (V3-valeur): code in the colours of the editor, on as
// many lines as it has, which grows from one line to eight, then scrolls; with what TypeScript
// proposes as it is typed (ADR 0019, « La complétion d'une expression »). It is a native textarea,
// never remounted, whether a completion is given or not: the focus, the history of the field
// (Ctrl Z) and the drawer's rules stay. Its text is transparent over the same text in colour, laid
// out alike, character for character. Entrée writes, Maj Entrée starts a line, leaving a touched
// field writes, Échap puts the value back then closes the drawer; an open list comes first: Échap
// closes it, Entrée takes the proposition chosen, and a proposition taken only changes the field.
// The attributes are those CodeMirror puts on its own field, which keeps its role of textbox.

/** At most this many propositions: the others are a letter away. */
const SHOWN = 100;
/** How long the typing pauses before TypeScript is asked. */
const ASK_DELAY_MS = 100;
/** With less room than this under the field, and more above it, the list opens above. */
const ROOM_BELOW = 180;
const MIN_HEIGHT = 96;
const MAX_HEIGHT = 224;
/** How far PageDown and PageUp move in the list. */
const PAGE = 10;

/**
 * What the textarea and its colours share, so that each character of one lies on the same
 * character of the other: one cell of a grid, the font of code, its lines (1.25rem each, 20 px at
 * the largest text size; eight in `max-h-40`), the same wrapping, no box of their own. On a touch
 * screen, the size every field takes there (styles.css), which no utility beats.
 */
const LAYER =
  "col-start-1 row-start-1 m-0 min-w-0 border-0 p-0 font-mono text-(length:--code-size) leading-5 tracking-normal whitespace-pre-wrap [overflow-wrap:anywhere] pointer-coarse:text-[max(1rem,16px)]";

/**
 * As lib/keymap.ts tells a Mac: there, Ctrl Espace changes the input source. Read at each key, as
 * its `altGraph` is, which a test stands in for.
 */
const onMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * What a textarea holds of a value: its line breaks as LF, as its `value` gives them. Held as the
 * code says (CRLF), React would set it again at each render, and the caret would go to the end.
 */
const heldOf = (value: string) => value.replace(/\r\n?/g, "\n");

const TRIGGER_SET: ReadonlySet<string> = new Set(TRIGGERS);

/** What a question was asked about: the value, the caret, and where the word at it starts. */
interface Base {
  typed: string;
  caret: number;
  start: number;
}

/** What TypeScript answered to a question. */
interface Offer extends Base {
  items: ExpressionItem[];
  incomplete: boolean;
}

/** A question on its way. */
interface Asking extends Base {
  controller: AbortController;
}

/**
 * Whether the value is still what a question was about: the same before the word and after the
 * caret, only letters of a word typed in between. Its propositions then hold, filtered.
 */
function fits(base: Base, value: string, caret: number) {
  return (
    caret >= base.start &&
    value.slice(0, base.start) === base.typed.slice(0, base.start) &&
    value.slice(caret) === base.typed.slice(base.caret) &&
    wordStart(value, caret) <= base.start
  );
}

/**
 * The propositions for what is typed since each starts: those that start with it first, then
 * those that hold it, each in TypeScript's order.
 */
function filtered(items: readonly ExpressionItem[], value: string, caret: number) {
  const first: ExpressionItem[] = [];
  const then: ExpressionItem[] = [];
  for (const item of items) {
    if (caret < item.from) continue;
    const query = value.slice(item.from, caret).toLowerCase();
    const filter = item.filter.toLowerCase();
    if (filter.startsWith(query)) first.push(item);
    else if (query !== "" && filter.includes(query)) then.push(item);
  }
  return [...first, ...then].slice(0, SHOWN);
}

/**
 * Whether what was typed asks TypeScript: a trigger character, or a letter of a word that does
 * not start with a digit (a number has nothing to complete).
 */
function asks(data: string, value: string, caret: number) {
  const last = data.at(-1);
  if (last === undefined) return false;
  if (TRIGGER_SET.has(last)) return true;
  if (wordStart(data, data.length) === data.length) return false;
  return !/^\d/.test(value.slice(wordStart(value, caret), caret));
}

/** The area the list must fit in: the nearest that scrolls, or the window. */
function areaOf(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") return parent.getBoundingClientRect();
  }
  return { top: 0, bottom: window.innerHeight };
}

/**
 * Where a character of the text drawn in an element stands on the screen: the box of a caret
 * before it, on its line as the text wraps. Past a line break, the start of the next line.
 */
function caretBox(element: HTMLElement, offset: number): DOMRect | undefined {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let left = offset;
  let last: Text | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (left < text.length) return boxIn(text, left);
    left -= text.length;
    last = text;
  }
  return last && boxIn(last, last.length);
}

function boxIn(text: Text, offset: number) {
  const range = document.createRange();
  range.setStart(text, offset);
  range.collapse(true);
  return range.getBoundingClientRect();
}

/**
 * An expression typed in a field, with what TypeScript proposes there when `complete` is given:
 * a list under the field (above it when the room below is short) that opens only with something
 * in it, nothing chosen. ↓ ↑ go through it, Entrée or a click takes a proposition, Tab never
 * does. Ctrl Espace asks (Alt ` or Alt i on a Mac), and says why nothing is offered. « Ouvrir dans
 * le code », under it, opens the Code view at the value when `onShowCode` is given. With
 * `statements`, it holds statements, coloured as such: the code of a block of code.
 */
export function ExpressionField({
  label,
  value,
  complete,
  onValue,
  onKeyDown,
  onBlur,
  onShowCode,
  statements = false,
  readOnly = false,
  id: fieldId,
  className,
  ...input
}: Omit<
  ComponentProps<"textarea">,
  "value" | "onChange" | "onKeyDown" | "onBlur" | "onSelect" | "rows"
> & {
  /** The name of the value: the list is « <label> : propositions ». */
  label: string;
  value: string;
  /** What TypeScript proposes; none: a plain field. */
  complete: Complete | undefined;
  onValue: (next: string) => void;
  /** The keys the list does not take: Entrée writes, Échap puts back. */
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onBlur: () => void;
  /** Opens the Code view at the value; none: the field has no way there. */
  onShowCode?: (() => void) | undefined;
  /** Statements, not an expression: read as such to be coloured. */
  statements?: boolean;
}) {
  const { t } = useTranslation("parts");
  const own = useId();
  const id = fieldId ?? own;
  const field = useRef<HTMLTextAreaElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const colours = useRef<HTMLDivElement>(null);
  const [offer, setOffer] = useState<Offer>();
  const [active, setActive] = useState(-1);
  // Closed with Échap: the propositions stay, for the typing that goes on.
  const [closed, setClosed] = useState(false);
  // Where the caret was at the last change: the word filters the propositions up to it.
  const [caret, setCaret] = useState(value.length);
  const [placement, setPlacement] = useState({ up: false, maxHeight: MAX_HEIGHT });
  // The last value given to `onValue`: another one is the value put back, or read again.
  const [reported, setReported] = useState(value);
  const [wasReadOnly, setWasReadOnly] = useState(readOnly);
  // Put back or read again, the propositions were for another value; read only (a write on its
  // way, a merge), nothing is offered. Adjusted as the render reads them, not in an effect.
  if (value !== reported || readOnly !== wasReadOnly) {
    setReported(value);
    setWasReadOnly(readOnly);
    if (value !== reported || readOnly) {
      setOffer(undefined);
      setActive(-1);
      setClosed(false);
    }
  }
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const question = useRef<Asking | undefined>(undefined);
  // The newest of each: a question asked later reads them, whatever render it was asked from.
  const latest = useRef(complete);
  const readOnlyNow = useRef(readOnly);
  // A proposition being taken: its own change asks nothing.
  const picking = useRef(false);
  // Where the caret goes once a proposition taken without `insertText` is drawn.
  const caretAfter = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    latest.current = complete;
    readOnlyNow.current = readOnly;
  });

  const enabled = complete !== undefined && !readOnly;
  // The propositions are for what the field holds, which a question was asked about. A value
  // whose line breaks the field holds otherwise is not reported through `onValue`: that would
  // make it touched, and leaving the field would write it.
  const held = heldOf(value);
  const shown = useMemo(
    () => (offer && fits(offer, held, caret) ? filtered(offer.items, held, caret) : []),
    [offer, held, caret],
  );
  const open = shown.length > 0 && !closed && enabled;

  /** Gives up the question waiting or on its way. */
  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    question.current?.controller.abort();
    question.current = undefined;
  }, []);
  /** Gives up the question and the propositions. */
  const dismiss = useCallback(() => {
    cancel();
    setOffer(undefined);
    setActive(-1);
    setClosed(false);
  }, [cancel]);

  /** Asks TypeScript about the value and the caret as they are now. */
  const ask = (explicit: boolean) => {
    cancel();
    const element = field.current;
    const completion = latest.current;
    if (!element || !completion) return;
    const typed = element.value;
    const at = element.selectionStart ?? typed.length;
    const before = typed[at - 1];
    // Invoked, never triggered: TypeScript 7 refuses a trigger it does not declare.
    const trigger =
      !explicit && before !== undefined && TRIGGER_SET.has(before) ? before : undefined;
    const controller = new AbortController();
    const asking: Asking = { controller, typed, caret: at, start: wordStart(typed, at) };
    question.current = asking;
    void completion({ typed, caret: at, trigger }, controller.signal).then((answer) => {
      if (controller.signal.aborted) return;
      if (question.current === asking) question.current = undefined;
      if (answer.status !== "ready") {
        if (explicit) announce(STATUS_TEXT[answer.status]);
        return;
      }
      // Typed past, left, or read only meanwhile: it holds no more.
      const now = element.selectionStart ?? element.value.length;
      if (
        document.activeElement !== element ||
        readOnlyNow.current ||
        !fits({ typed, caret: at, start: answer.start }, element.value, now)
      ) {
        return;
      }
      if (explicit && answer.items.length === 0) announce(t("expression.none"));
      setOffer({
        typed,
        caret: at,
        start: answer.start,
        items: answer.items,
        incomplete: answer.incomplete,
      });
      setCaret(now);
      setActive(-1);
      setClosed(false);
    });
  };

  /**
   * Asks after a pause in the typing: not again while the question on its way is still about
   * this word, whose answer is filtered as it lands. One question per word, however slow.
   */
  const schedule = (next: string, at: number) => {
    const asking = question.current;
    if (asking && fits(asking, next, at)) return;
    cancel();
    timer.current = setTimeout(() => ask(false), ASK_DELAY_MS);
  };

  /** Something typed: the propositions filtered, or asked again, or given up. */
  const typedIn = (next: string, at: number, inserted: string | undefined) => {
    if (offer && !offer.incomplete && fits(offer, next, at)) {
      // The same word, filtered: nothing to ask. Typing opens again a list closed with Échap.
      setActive(-1);
      if (inserted !== undefined) setClosed(false);
      return;
    }
    setOffer(undefined);
    setActive(-1);
    if (inserted !== undefined && asks(inserted, next, at)) schedule(next, at);
    else cancel();
  };

  const change = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const next = event.target.value;
    const at = event.target.selectionStart ?? next.length;
    setReported(next);
    onValue(next);
    setCaret(at);
    const native = event.nativeEvent as InputEvent;
    if (picking.current || !enabled || native.isComposing) return;
    // A deletion, a line break, a paste, a drop, an undo: nothing is asked.
    typedIn(next, at, native.inputType === "insertText" ? (native.data ?? "") : undefined);
  };

  const compositionEnd = (event: CompositionEvent<HTMLTextAreaElement>) => {
    const element = event.currentTarget;
    if (!enabled) return;
    typedIn(element.value, element.selectionStart ?? element.value.length, event.data);
  };

  /**
   * Puts a proposition in place of the range TypeScript gave, grown by what was typed since, and
   * up to the end of a selection that starts at the caret when that is further: a key typed would
   * replace it, as CodeMirror does. Never grown by the selection on top: TypeScript may already
   * stretch its range over the word after the caret (`?.delivered_at` over `.delivered_at`, a
   * literal over all its string holds), and what follows the selection would go.
   */
  const pick = (item: ExpressionItem) => {
    const element = field.current;
    if (!element || !offer) return;
    const text = element.value;
    const start = element.selectionStart ?? text.length;
    const end = element.selectionEnd ?? text.length;
    const to = Math.max(item.from, item.to + (start - offer.caret), end);
    dismiss();
    element.setSelectionRange(item.from, to);
    // As typing: Ctrl Z takes it back. Written only on Entrée, or when the field is left.
    picking.current = true;
    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, item.insert);
    } finally {
      picking.current = false;
    }
    if (!inserted) {
      const next = text.slice(0, item.from) + item.insert + text.slice(to);
      setReported(next);
      caretAfter.current = item.from + item.insert.length;
      onValue(next);
    }
  };

  /**
   * Keeps the caret's line in view in the field, once it holds more than eight: the textarea is
   * as tall as its text, and the box around it scrolls.
   */
  const reveal = () => {
    const element = field.current;
    const box = scroller.current;
    if (!element || !box || !colours.current || box.scrollHeight <= box.clientHeight) return;
    const head =
      element.selectionDirection === "backward" ? element.selectionStart : element.selectionEnd;
    const at = caretBox(colours.current, head);
    if (!at) return;
    // The caret is as tall as the font, not as its line: the line is counted from the top.
    const line = Number.parseFloat(getComputedStyle(colours.current).lineHeight);
    const text = colours.current.getBoundingClientRect();
    const top = text.top + line * Math.floor(((at.top + at.bottom) / 2 - text.top) / line);
    const view = box.getBoundingClientRect();
    if (top < view.top) box.scrollTop -= view.top - top;
    else if (top + line > view.bottom) box.scrollTop += top + line - view.bottom;
  };

  /**
   * The selection moved by a means the list does not take (Ctrl A, a Mac's Ctrl A E B F, Select
   * all from the context menu): the propositions were filtered at a caret that is no longer
   * there, and taking one would land at the old place. Only a change is said: a selection made
   * before a question, and kept, leaves the list open.
   */
  const selectionMoved = () => {
    const element = field.current;
    if (!offer || !element) return;
    if (element.selectionStart !== caret || element.selectionEnd !== caret) dismiss();
  };
  const latestSelectionMoved = useRef(selectionMoved);
  const latestReveal = useRef(reveal);
  useLayoutEffect(() => {
    latestSelectionMoved.current = selectionMoved;
    latestReveal.current = reveal;
  });
  // React's `onSelect` says a selection moved by a key or the mouse, in any browser; Select all
  // from the context menu, only `selectionchange` says. Chrome fires it at the field, where React
  // does not read it: it is listened at the document, which it bubbles to, and where older
  // browsers fire it. A caret moved to a line out of view brings that line into view.
  useEffect(() => {
    const listener = () => {
      if (document.activeElement !== field.current) return;
      latestSelectionMoved.current();
      latestReveal.current();
    };
    document.addEventListener("selectionchange", listener);
    return () => document.removeEventListener("selectionchange", listener);
  }, []);
  // A line typed past the eighth: the field grew at this render, and its last line shows.
  useLayoutEffect(() => {
    if (document.activeElement === field.current) latestReveal.current();
  }, [held]);

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key } = event;
    const invoked =
      (event.code === "Space" && event.ctrlKey) ||
      (event.altKey && (event.code === "Backquote" || event.code === "KeyI") && onMac());
    if (invoked && enabled) {
      event.preventDefault();
      ask(true);
      return;
    }
    if (key === "Enter" && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      // A new line, which the textarea makes: never a pick, nor a write.
      if (open) dismiss();
      return;
    }
    if (!open) {
      // Entrée writes at once, Échap puts back: the question on its way is not waited for.
      if (key === "Enter" || key === "Escape") cancel();
      onKeyDown(event);
      return;
    }
    const last = shown.length - 1;
    switch (key) {
      case "ArrowDown":
        event.preventDefault();
        setActive(active >= last ? 0 : active + 1);
        return;
      case "ArrowUp":
        event.preventDefault();
        setActive(active <= 0 ? last : active - 1);
        return;
      case "PageDown":
      case "PageUp":
        event.preventDefault();
        setActive(Math.min(last, Math.max(0, active + (key === "PageDown" ? PAGE : -PAGE))));
        return;
      case "Enter": {
        const item = shown[active];
        if (item) {
          // Taken, not written: the next Entrée writes.
          event.preventDefault();
          pick(item);
          return;
        }
        dismiss();
        onKeyDown(event);
        return;
      }
      case "Escape":
        // The list only: the drawer sees it prevented, and stays.
        event.preventDefault();
        cancel();
        setClosed(true);
        return;
      case "Tab":
      case "ArrowLeft":
      case "ArrowRight":
      case "Home":
      case "End":
        // Never a pick: the caret moves, or the field is left, which writes what is typed.
        dismiss();
        onKeyDown(event);
        return;
      default:
        onKeyDown(event);
    }
  };

  // Read only, the question on its way is given up too; and on the way out.
  useEffect(() => {
    if (readOnly) cancel();
  }, [readOnly, cancel]);
  useEffect(() => cancel, [cancel]);
  useLayoutEffect(() => {
    const at = caretAfter.current;
    if (at === undefined) return;
    caretAfter.current = undefined;
    field.current?.setSelectionRange(at, at);
  });
  // Where it opens: below, unless the room there is short and there is more above.
  useLayoutEffect(() => {
    if (!open || !wrapper.current) return;
    const box = wrapper.current.getBoundingClientRect();
    const area = areaOf(wrapper.current);
    const below = area.bottom - box.bottom;
    const above = box.top - area.top;
    const up = below < ROOM_BELOW && above > below;
    const maxHeight = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, (up ? above : below) - 8));
    setPlacement((now) => (now.up === up && now.maxHeight === maxHeight ? now : { up, maxHeight }));
  }, [open, shown.length]);
  // Under the word being completed, as it stands on its line, not at the start of the field: the
  // list follows the typing.
  const listbox = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(0);
  const wordFrom = offer?.start;
  useLayoutEffect(() => {
    const box = wrapper.current;
    if (!open || wordFrom === undefined || !box || !colours.current || !listbox.current) return;
    const word = caretBox(colours.current, wordFrom);
    const from = word ? word.left - box.getBoundingClientRect().left : 0;
    setLeft(placeUnder(from, listbox.current.offsetWidth, box.offsetWidth));
  }, [open, wordFrom, held, shown.length]);
  useLayoutEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(`${id}-proposition-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, id]);

  const invalid = input["aria-invalid"] === true || input["aria-invalid"] === "true";
  return (
    <div ref={wrapper} className="relative">
      <div
        className={cn(
          "flex flex-col gap-0.5 rounded-lg border border-input bg-transparent py-1 pr-2 pl-2.5 transition-[color,background-color,border-color,box-shadow] duration-base hover:border-muted-foreground has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-3 has-[textarea:focus-visible]:ring-ring/50 dark:bg-input/14",
          invalid &&
            "border-destructive ring-3 ring-destructive/20 dark:border-destructive/50 dark:ring-destructive/40",
          className,
        )}
      >
        <div ref={scroller} className="max-h-40 overflow-y-auto">
          {/* One column as wide as the field: not as wide as the longest line unwrapped. */}
          <div className="grid grid-cols-1">
            <div ref={colours} aria-hidden className={cn(LAYER, "pointer-events-none")}>
              <CodeTokens code={held} expression={!statements} />
              {/* A last line with nothing on it yet is a line: the textarea shows it. */}
              {held.endsWith("\n") && " "}
            </div>
            <textarea
              {...input}
              ref={field}
              id={id}
              rows={1}
              value={held}
              readOnly={readOnly}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              className={cn(
                LAYER,
                "resize-none overflow-hidden bg-transparent text-transparent caret-foreground outline-none selection:bg-ring/40 placeholder:text-muted-foreground",
              )}
              aria-autocomplete={enabled ? "list" : undefined}
              aria-haspopup={open ? "listbox" : undefined}
              aria-controls={open ? `${id}-propositions` : undefined}
              aria-activedescendant={
                open && active >= 0 ? `${id}-proposition-${active}` : undefined
              }
              onChange={change}
              onCompositionEnd={compositionEnd}
              onKeyDown={keyDown}
              onSelect={selectionMoved}
              onClick={dismiss}
              onBlur={() => {
                dismiss();
                onBlur();
              }}
            />
          </div>
        </div>
        {onShowCode && (
          <button
            type="button"
            title={t("expression.openAtValue")}
            className={cn(
              textLink,
              "inline-flex h-[18px] items-center gap-1 self-end rounded-sm text-[11.5px] whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            )}
            onClick={onShowCode}
          >
            <Code aria-hidden className="size-3.5" />
            {t("expression.open")}
          </button>
        )}
      </div>
      {open && (
        <div
          ref={listbox}
          role="listbox"
          id={`${id}-propositions`}
          aria-label={t("expression.suggestions", { label })}
          // The focus stays in the field: a click takes a proposition, and nothing more.
          onMouseDown={(event) => event.preventDefault()}
          style={{ maxHeight: placement.maxHeight, left }}
          className={cn(
            "absolute z-50 w-max max-w-full min-w-48 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md",
            placement.up ? "bottom-full mb-1" : "top-full mt-1",
          )}
        >
          {shown.map((item, index) => (
            <div
              // oxlint-disable-next-line react/no-array-index-key -- two propositions may share a label
              key={`${index}:${item.label}`}
              role="option"
              id={`${id}-proposition-${index}`}
              aria-selected={index === active}
              data-highlighted={index === active || undefined}
              className={cn(menuItem, "font-mono text-xs hover:bg-accent")}
              onClick={() => pick(item)}
            >
              {item.kind && <KindChip kind={item.kind} />}
              <span className="min-w-0 truncate">
                <Matched label={item.label} typed={held.slice(item.from, caret)} />
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
