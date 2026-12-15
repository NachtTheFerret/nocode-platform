import { type LucideIcon, Search, X } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Matched } from "#src/components/ui/completion";
import { plain } from "#src/lib/query-words";
import { offsetInField, placeUnder } from "#src/lib/text-offset";
import { cn } from "#src/lib/utils";

/** A key of a bar: the word it writes, its icon, and what it filters on, said beside it. */
export interface BarKey {
  word: string;
  icon: LucideIcon;
  hint: string;
}

/** A value a bar proposes after a key, what it means, and its own icon (a status). */
export interface BarValue {
  word: string;
  hint?: string | undefined;
  icon?: ReactNode;
}

/**
 * What a bar reads and writes for the list it filters: its keys, the values it proposes after
 * each, the query its words say, and the words of a query, a condition each.
 */
export interface BarLanguage<Query> {
  keys: readonly BarKey[];
  values: (key: string) => BarValue[];
  parse: (text: string) => { query: Query; problems: string[] };
  parts: (query: Query) => { key: keyof Query; text: string }[];
}

/** The word being typed, before the caret, and where it starts. */
function wordAt(text: string, caret: number) {
  const before = text.slice(0, caret);
  const start = before.search(/\S+$/);
  return start < 0 ? { start: caret, word: "" } : { start, word: before.slice(start) };
}

/** A proposition: what it writes, what it shows, what of it was typed, and what says what it is. */
interface Suggestion {
  text: string;
  label: string;
  typed: string;
  icon: ReactNode;
  hint?: string | undefined;
}

/** The icon of a key, or room for one. */
function KeyIcon({ bar }: { bar: BarKey | undefined }) {
  const Icon = bar?.icon;
  return Icon ? (
    <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  ) : (
    <span aria-hidden className="size-3.5 shrink-0" />
  );
}

/** What the word being typed may become: a key, or a value of its key. */
function suggestionsFor<Query>(word: string, language: BarLanguage<Query>): Suggestion[] {
  const colon = word.indexOf(":");
  if (colon < 0) {
    return language.keys
      .filter((key) => plain(key.word).startsWith(plain(word)))
      .map((key) => ({
        text: `${key.word}:`,
        label: `${key.word}:`,
        typed: word,
        icon: <KeyIcon bar={key} />,
        hint: key.hint,
      }));
  }
  const key = word.slice(0, colon);
  const value = word.slice(colon + 1);
  const comma = value.lastIndexOf(",");
  const done = value.slice(0, comma + 1);
  const typing = value.slice(comma + 1);
  const known = language.keys.find((candidate) => plain(candidate.word) === plain(key));
  if (!known) {
    return [];
  }
  return language
    .values(known.word)
    .filter(
      ({ word: candidate }) => plain(candidate).startsWith(plain(typing)) && candidate !== typing,
    )
    .map(({ word: candidate, hint, icon }) => ({
      text: `${key}:${done}${candidate}`,
      label: candidate,
      typed: typing,
      icon: icon ?? <KeyIcon bar={known} />,
      hint,
    }));
}

/** A query without one of its conditions. */
function without<Query extends object>(query: Query, key: keyof Query): Query {
  const rest = { ...query };
  delete rest[key];
  return rest;
}

/**
 * The query of a list in words, `statut:échoué workflow:ship-order depuis:24h dupont`. Each
 * condition of the query is a chip in the field, its × takes it away; the field holds the words
 * of the input and what is being typed. Enter applies what was typed, and says what it could not
 * read; a value chosen in the list of propositions applies at once. The words being typed are
 * completed (a key, then its values) from a list the arrows go through. The chips are the
 * query of the page, whatever wrote it (the facets, a link, a view): the facets and the chips
 * say the same.
 *
 * `live`: the words of the input apply as they are typed, the list of a page filtering itself;
 * otherwise, with the rest, on Enter.
 */
export function QueryBar<Query extends { q?: string | undefined }>({
  label,
  placeholder,
  language,
  query,
  onApply,
  live = false,
}: {
  /** The name of the field. */
  label: string;
  placeholder: string;
  language: BarLanguage<Query>;
  query: Query;
  onApply: (query: Query) => void;
  live?: boolean;
}) {
  const { t } = useTranslation("common");
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const conditions = language.parts(query).filter((part) => part.key !== "q");
  const [typed, setTyped] = useState<string>();
  const [caret, setCaret] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [problems, setProblems] = useState<string[]>([]);
  // Live, the words the field gave the address come back from it a moment later: they do not
  // replace what is typed, which would put the caret at the end; other words (a link, Back) do.
  const [words, setWords] = useState({ seen: query.q, given: [] as (string | undefined)[] });
  if (live && words.seen !== query.q) {
    const at = words.given.indexOf(query.q);
    setWords({ seen: query.q, given: at >= 0 ? words.given.slice(at + 1) : [] });
    if (at < 0) {
      setTyped(undefined);
    }
  }
  const text = typed ?? query.q ?? "";
  const { start, word } = wordAt(text, caret);
  const suggestions = open ? suggestionsFor(word, language).slice(0, 8) : [];
  const list = useRef<HTMLUListElement>(null);
  // Under the word being typed, not at the start of the field: the list follows the typing.
  const [left, setLeft] = useState(0);
  const listed = suggestions.length > 0;
  useLayoutEffect(() => {
    const box = input.current;
    if (!listed || !box || !list.current || !field.current) return;
    const at = box.getBoundingClientRect().left - field.current.getBoundingClientRect().left;
    setLeft(
      placeUnder(
        at + offsetInField(box, start),
        list.current.offsetWidth,
        field.current.offsetWidth,
      ),
    );
  }, [listed, start, text]);

  /** The query of the chips and of `written`: a condition typed again replaces its chip. */
  const apply = (written: string) => {
    const parsed = language.parse([...conditions.map((part) => part.text), written].join(" "));
    setProblems(parsed.problems);
    setTyped(undefined);
    setOpen(false);
    setActive(-1);
    onApply(parsed.query);
  };
  const type = (next: string) => {
    setTyped(next);
    if (live) {
      // The words alone: a condition being typed waits for Enter or its value.
      const q = language.parse(next).query.q;
      setWords((current) => ({ ...current, given: [...current.given, q] }));
      onApply({ ...query, q });
    }
  };
  const accept = (suggestion: Suggestion) => {
    const end = start + word.length;
    const rest = text.slice(end).replace(/^\s+/, "");
    if (!suggestion.text.endsWith(":")) {
      // A value: its condition is complete, and applies.
      apply(`${text.slice(0, start)}${suggestion.text} ${rest}`);
      requestAnimationFrame(() => input.current?.focus());
      return;
    }
    // A key waits for its value.
    const next = `${text.slice(0, start)}${suggestion.text}${rest}`;
    const at = start + suggestion.text.length;
    setTyped(next);
    setCaret(at);
    setActive(-1);
    requestAnimationFrame(() => input.current?.setSelectionRange(at, at));
  };
  /** Takes a chip away: the rest applies, what is typed stays. */
  const remove = (key: keyof Query) => {
    setProblems([]);
    onApply(without(query, key));
  };

  return (
    <div className="relative flex min-w-0 flex-1 basis-80 flex-col gap-1">
      {/* The box of the field: its chips, then the input. A click on it, between them, goes to
          the input. */}
      <div
        ref={field}
        data-slot="query-field"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            event.preventDefault();
            input.current?.focus();
          }
        }}
        className="relative flex min-h-8 w-full min-w-0 cursor-text flex-wrap items-center gap-1 rounded-lg border border-input bg-transparent py-0.5 pr-1 pl-8 transition-[color,background-color,border-color,box-shadow] duration-base hover:border-muted-foreground has-[input:focus-visible]:border-ring has-[input:focus-visible]:ring-3 has-[input:focus-visible]:ring-ring/50 dark:bg-input/14 pointer-coarse:min-h-11 pointer-coarse:py-0"
      >
        {/* On the first line, however many lines the chips take. */}
        <span
          aria-hidden
          className="pointer-events-none absolute top-0.5 left-2.5 flex h-6 items-center pointer-coarse:top-0 pointer-coarse:h-11"
        >
          <Search className="size-4 text-muted-foreground" />
        </span>
        {conditions.length > 0 && (
          <ul
            aria-label={t("query.conditions")}
            className="flex max-w-full min-w-0 flex-wrap gap-1"
          >
            {conditions.map((part) => (
              <li
                key={String(part.key)}
                className="flex h-6 max-w-full min-w-0 items-center gap-0.5 rounded-md border border-selected-border/60 bg-selected pl-1.5 font-mono text-[0.8rem]"
              >
                <span className="min-w-0 truncate" title={part.text}>
                  {part.text}
                </span>
                <button
                  type="button"
                  aria-label={t("query.remove", { condition: part.text })}
                  onClick={() => remove(part.key)}
                  className="hit-area grid size-5 shrink-0 place-items-center rounded text-muted-foreground outline-none hover:bg-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X aria-hidden className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          ref={input}
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-expanded={suggestions.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          aria-describedby={`${id}-hint ${id}-problems`}
          value={text}
          // Its chips say the query already: the field waits for more.
          placeholder={conditions.length > 0 ? "" : placeholder}
          spellCheck={false}
          autoComplete="off"
          className="h-[max(1.5rem,24px)] min-w-24 flex-1 bg-transparent pl-1 font-mono text-[0.8rem] outline-none placeholder:font-sans placeholder:text-muted-foreground pointer-coarse:h-11"
          onChange={(event) => {
            type(event.target.value);
            setCaret(event.target.selectionStart ?? event.target.value.length);
            setOpen(true);
            setActive(-1);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(event) => {
            const box = event.currentTarget;
            if (event.key === "ArrowDown" && suggestions.length > 0) {
              event.preventDefault();
              setActive((current) => (current + 1) % suggestions.length);
            } else if (event.key === "ArrowUp" && suggestions.length > 0) {
              event.preventDefault();
              setActive((current) => (current <= 0 ? suggestions.length - 1 : current - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (active >= 0 && suggestions[active]) {
                accept(suggestions[active]);
              } else {
                apply(text);
              }
            } else if (event.key === "Tab" && active >= 0 && suggestions[active]) {
              event.preventDefault();
              accept(suggestions[active]);
            } else if (event.key === "Escape") {
              if (suggestions.length > 0) {
                event.preventDefault();
                setOpen(false);
              } else if (typed !== undefined) {
                event.preventDefault();
                setTyped(undefined);
                setProblems([]);
              }
            } else if (
              event.key === "Backspace" &&
              text === "" &&
              box.selectionStart === 0 &&
              conditions.length > 0
            ) {
              // Back into the last chip: its words, to change, and the rest applies.
              event.preventDefault();
              const last = conditions.at(-1)!;
              remove(last.key);
              setTyped(last.text);
              setCaret(last.text.length);
            }
          }}
        />
      </div>
      <span id={`${id}-hint`} className="sr-only">
        {t("query.help")}
      </span>
      <ul
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label={t("query.suggestions")}
        style={{ left }}
        className={cn(
          "absolute top-9 z-30 max-w-full min-w-56 overflow-hidden rounded-lg border bg-popover p-1 text-sm shadow-lg pointer-coarse:top-12",
          !listed && "hidden",
        )}
      >
        {suggestions.map((suggestion, index) => (
          <li
            key={suggestion.text}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === active}
            // Named by what it writes; what it means is its description.
            aria-description={suggestion.hint}
            // Before the blur of the field: the click lands.
            onMouseDown={(event) => {
              event.preventDefault();
              accept(suggestion);
            }}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 font-mono text-[0.8rem] hover:bg-row-hover aria-selected:bg-accent pointer-coarse:min-h-11"
          >
            {suggestion.icon}
            <span className="min-w-0 truncate">
              <Matched label={suggestion.label} typed={suggestion.typed} />
            </span>
            {suggestion.hint && (
              <span
                aria-hidden
                className="ml-auto shrink-0 pl-4 font-sans text-xs text-muted-foreground"
              >
                {suggestion.hint}
              </span>
            )}
          </li>
        ))}
      </ul>
      <div
        id={`${id}-problems`}
        role="alert"
        className="flex flex-col text-xs text-destructive empty:hidden"
      >
        {problems.map((problem) => (
          <span key={problem}>{problem}</span>
        ))}
      </div>
    </div>
  );
}
