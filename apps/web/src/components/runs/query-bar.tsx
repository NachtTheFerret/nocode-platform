import { Search } from "lucide-react";
import { useId, useRef, useState } from "react";

import { BAR_KEYS, parseQuery, queryText, type RunQuery, STATUS_WORDS } from "#src/lib/run-query";
import { cn } from "#src/lib/utils";

/** What the bar proposes after a key: its values, or examples of them. */
function valuesOf(key: string, workflows: string[]) {
  switch (key) {
    case "statut":
      return Object.entries(STATUS_WORDS)
        .filter(([status]) => status !== "paused")
        .map(([, word]) => word);
    case "workflow":
      return workflows;
    case "tri":
      return ["récent", "ancien", "long", "court"];
    case "depuis":
      return ["1h", "24h", "7j", "30j"];
    case "durée":
      return [">1s", ">10s", ">1m", "<1s"];
    default:
      return [];
  }
}

const plain = (word: string) =>
  word
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** The word being typed, before the caret, and where it starts. */
function wordAt(text: string, caret: number) {
  const before = text.slice(0, caret);
  const start = before.search(/\S+$/);
  return start < 0 ? { start: caret, word: "" } : { start, word: before.slice(start) };
}

/** What the word being typed may become: a key, or a value of its key. */
function suggestionsFor(word: string, workflows: string[]) {
  const colon = word.indexOf(":");
  if (colon < 0) {
    return BAR_KEYS.filter((key) => plain(key).startsWith(plain(word))).map((key) => ({
      text: `${key}:`,
      label: `${key}:`,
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
    .filter((candidate) => plain(candidate).startsWith(plain(typing)) && candidate !== typing)
    .map((candidate) => ({ text: `${key}:${done}${candidate}`, label: candidate }));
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
        id={`${id}-list`}
        role="listbox"
        aria-label="Propositions"
        className={cn(
          "absolute top-9 left-0 z-30 min-w-56 overflow-hidden rounded-lg border bg-popover p-1 text-sm shadow-lg",
          suggestions.length === 0 && "hidden",
        )}
      >
        {suggestions.map((suggestion, index) => (
          <li
            key={suggestion.text}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === active}
            // Before the blur of the field: the click lands.
            onMouseDown={(event) => {
              event.preventDefault();
              accept(suggestion.text);
            }}
            className="cursor-pointer rounded-md px-2 py-1.5 font-mono text-[0.8rem] hover:bg-row-hover aria-selected:bg-accent pointer-coarse:min-h-11"
          >
            {suggestion.label}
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
