import {
  ArrowDownUp,
  CalendarClock,
  CircleDot,
  Clock,
  type LucideIcon,
  ListOrdered,
  Search,
  Tag,
  Timer,
  TriangleAlert,
  Workflow,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { RunStatusIcon } from "#src/components/status";
import { Matched } from "#src/components/ui/completion";
import {
  BAR_KEYS,
  DURATIONS,
  FILTERED_STATUSES,
  ORDER_WORDS,
  parseQuery,
  PERIODS,
  plain,
  queryText,
  type RunQuery,
  STATUS_WORDS,
} from "#src/lib/run-query";
import { offsetInField, placeUnder } from "#src/lib/text-offset";
import { cn } from "#src/lib/utils";

/** What each key of the bar filters on, and its icon: the list says it beside the key. */
const KEY_HINTS: Record<string, { icon: LucideIcon; hint: string }> = {
  statut: { icon: CircleDot, hint: "Statut du run" },
  workflow: { icon: Workflow, hint: "Workflow lancé" },
  version: { icon: Tag, hint: "Version du workflow" },
  depuis: { icon: Clock, hint: "Démarré depuis" },
  avant: { icon: CalendarClock, hint: "Démarré avant" },
  durée: { icon: Timer, hint: "Durée du run" },
  étape: { icon: ListOrdered, hint: "Étape du run" },
  erreur: { icon: TriangleAlert, hint: "Texte de l'erreur" },
  tri: { icon: ArrowDownUp, hint: "Ordre de la liste" },
};

/** A value the bar proposes after a key, what it means, and the status it is, for its icon. */
interface Value {
  word: string;
  hint?: string;
  status?: string;
}

/** What the bar proposes after a key: its values, or examples of them. */
function valuesOf(key: string, workflows: string[]): Value[] {
  switch (key) {
    case "statut":
      return FILTERED_STATUSES.map((status) => ({ word: STATUS_WORDS[status], status }));
    case "workflow":
      return workflows.map((word) => ({ word }));
    case "tri":
      return Object.values(ORDER_WORDS).map((word) => ({ word }));
    case "depuis":
      return PERIODS.map((period) => ({ word: period.value, hint: period.label }));
    case "durée":
      return DURATIONS.map((duration) => ({ word: duration.value, hint: duration.label }));
    default:
      return [];
  }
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
  key: string;
  hint?: string;
  status?: string;
}

/** What the word being typed may become: a key, or a value of its key. */
function suggestionsFor(word: string, workflows: string[]): Suggestion[] {
  const colon = word.indexOf(":");
  if (colon < 0) {
    return BAR_KEYS.filter((key) => plain(key).startsWith(plain(word))).map((key) => ({
      text: `${key}:`,
      label: `${key}:`,
      typed: word,
      key,
      hint: KEY_HINTS[key]?.hint,
    }));
  }
  const key = word.slice(0, colon);
  const value = word.slice(colon + 1);
  const comma = value.lastIndexOf(",");
  const done = value.slice(0, comma + 1);
  const typing = value.slice(comma + 1);
  const known = BAR_KEYS.find((candidate) => plain(candidate) === plain(key));
  if (!known) {
    return [];
  }
  return valuesOf(known, workflows)
    .filter(
      ({ word: candidate }) => plain(candidate).startsWith(plain(typing)) && candidate !== typing,
    )
    .map(({ word: candidate, hint, status }) => ({
      text: `${key}:${done}${candidate}`,
      label: candidate,
      typed: typing,
      key: known,
      hint,
      status,
    }));
}

/** The icon of a proposition: the status it is, or the icon of its key. */
function SuggestionIcon({ suggestion }: { suggestion: Suggestion }) {
  if (suggestion.status) return <RunStatusIcon status={suggestion.status} className="size-3.5" />;
  const Icon = KEY_HINTS[suggestion.key]?.icon;
  return Icon ? (
    <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  ) : (
    <span aria-hidden className="size-3.5 shrink-0" />
  );
}

/**
 * The query of the list in words, `statut:échoué workflow:ship-order depuis:24h dupont`: Enter
 * applies it, and says what it could not read; the words being typed are completed (a key, then
 * its values) from a list the arrows go through. It shows the query of the page, whatever wrote it
 * (the facets, a link, a view), until something is typed in it.
 */
export function QueryBar({
  query,
  workflows,
  onApply,
}: {
  query: RunQuery;
  /** The slugs the bar completes `workflow:` with. */
  workflows: string[];
  onApply: (query: RunQuery) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const shown = queryText(query);
  const [typed, setTyped] = useState<string>();
  const [caret, setCaret] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [problems, setProblems] = useState<string[]>([]);
  const text = typed ?? shown;
  const { start, word } = wordAt(text, caret);
  const suggestions = open ? suggestionsFor(word, workflows).slice(0, 8) : [];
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
    const parsed = parseQuery(text);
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
        <span className="sr-only">Requête des runs</span>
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
          placeholder="statut:échoué workflow:… depuis:24h, ou des mots de l'entrée"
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
            <SuggestionIcon suggestion={suggestion} />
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
