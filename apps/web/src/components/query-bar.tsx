import { type LucideIcon, Search } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";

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

/**
 * The query of a list in words, `statut:échoué workflow:ship-order depuis:24h dupont`: Enter
 * applies it, and says what it could not read; the words being typed are completed (a key, then
 * its values) from a list the arrows go through. It shows the query of the page, whatever wrote it
 * (the facets, a link, a view), until something is typed in it.
 */
export function QueryBar<Query>({
  label,
  placeholder,
  language,
  query,
  onApply,
}: {
  /** The name of the field. */
  label: string;
  placeholder: string;
  language: BarLanguage<Query>;
  query: Query;
  onApply: (query: Query) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const shown = language
    .parts(query)
    .map((part) => part.text)
    .join(" ");
  const [typed, setTyped] = useState<string>();
  const [caret, setCaret] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [problems, setProblems] = useState<string[]>([]);
  const text = typed ?? shown;
  const { start, word } = wordAt(text, caret);
  const suggestions = open ? suggestionsFor(word, language).slice(0, 8) : [];
  const list = useRef<HTMLUListElement>(null);
  // Under the word being typed, not at the start of the field: the list follows the typing.
  const [left, setLeft] = useState(0);
  const listed = suggestions.length > 0;
  useLayoutEffect(() => {
    const field = input.current;
    if (!listed || !field || !list.current) return;
    setLeft(placeUnder(offsetInField(field, start), list.current.offsetWidth, field.offsetWidth));
  }, [listed, start, text]);

  const apply = () => {
    const parsed = language.parse(text);
    setProblems(parsed.problems);
    setTyped(undefined);
    setOpen(false);
    onApply(parsed.query);
  };
  const accept = (completion: string) => {
    const end = start + word.length;
    // A key waits for its value; a value is followed by a space, for what comes next.
    const spaced = completion.endsWith(":") ? completion : `${completion} `;
    const next = `${text.slice(0, start)}${spaced}${text.slice(end).replace(/^\s+/, "")}`;
    const at = start + spaced.length;
    setTyped(next);
    setCaret(at);
    setActive(-1);
    requestAnimationFrame(() => input.current?.setSelectionRange(at, at));
  };

  return (
    <div className="relative flex min-w-0 flex-1 basis-80 flex-col gap-1">
      <label className="relative flex items-center">
        <span className="sr-only">{label}</span>
        <Search
          aria-hidden
          className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
        />
        <input
          ref={input}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={suggestions.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          aria-describedby={`${id}-hint ${id}-problems`}
          value={text}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent py-1 pr-2.5 pl-8 font-mono text-[0.8rem] transition-[color,background-color,border-color,box-shadow] duration-base outline-none placeholder:font-sans placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/14 pointer-coarse:h-11"
          onChange={(event) => {
            setTyped(event.target.value);
            setCaret(event.target.selectionStart ?? event.target.value.length);
            setOpen(true);
            setActive(-1);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && suggestions.length > 0) {
              event.preventDefault();
              setActive((current) => (current + 1) % suggestions.length);
            } else if (event.key === "ArrowUp" && suggestions.length > 0) {
              event.preventDefault();
              setActive((current) => (current <= 0 ? suggestions.length - 1 : current - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (active >= 0 && suggestions[active]) {
                accept(suggestions[active].text);
              } else {
                apply();
              }
            } else if (event.key === "Tab" && active >= 0 && suggestions[active]) {
              event.preventDefault();
              accept(suggestions[active].text);
            } else if (event.key === "Escape") {
              if (suggestions.length > 0) {
                event.preventDefault();
                setOpen(false);
              } else if (typed !== undefined) {
                event.preventDefault();
                setTyped(undefined);
                setProblems([]);
              }
            }
          }}
        />
      </label>
      <span id={`${id}-hint`} className="sr-only">
        Entrée applique la requête ; les flèches parcourent les propositions.
      </span>
      <ul
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label="Propositions"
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
              accept(suggestion.text);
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
