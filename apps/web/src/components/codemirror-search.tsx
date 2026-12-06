import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import type { EditorState, Extension } from "@codemirror/state";
import { type EditorView, type Panel, runScopeHandlers, type ViewUpdate } from "@codemirror/view";
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Regex,
  Replace,
  ReplaceAll,
  SquareDashedText,
  WholeWord,
  X,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { countOf, formatCount } from "#src/lib/format";
import { cn } from "#src/lib/utils";

// The search panel of every editor of code (the files, the values of a run): one line of icon
// buttons, its field as wide as it can be, where CodeMirror's own panel put words, checkboxes
// and a second line. Its replace line opens on demand, where the code can be written.

/** Past this many matches, the count stops: « 1 000+ ». */
const MOST = 1000;

/** The matches of a query, up to MOST, and which one the selection is on (0 when none is). */
export function countMatches(state: EditorState, query: SearchQuery) {
  const { from, to } = state.selection.main;
  const cursor = query.getCursor(state);
  let total = 0;
  let current = 0;
  for (let match = cursor.next(); !match.done; match = cursor.next()) {
    total += 1;
    if (match.value.from === from && match.value.to === to) current = total;
    if (total === MOST) return { total, current, more: !cursor.next().done };
  }
  return { total, current, more: false };
}

/** What the count says: « 3 sur 12 », « 12 résultats », « Aucun résultat ». */
function countLabel(state: EditorState, query: SearchQuery) {
  if (query.search === "") return "";
  // A search that is not empty is invalid only as a regular expression.
  if (!query.valid) return "Expression invalide";
  const { total, current, more } = countMatches(state, query);
  if (total === 0) return "Aucun résultat";
  const all = `${formatCount(total)}${more ? "+" : ""}`;
  return current > 0
    ? `${formatCount(current)} sur ${all}`
    : more
      ? `${all} résultats`
      : countOf(total, "résultat");
}

/** An option of the search, on or off, as an icon button that says so. */
function Toggle({
  label,
  pressed,
  onPressedChange,
  children,
}: {
  label: string;
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  children: ReactNode;
}) {
  return (
    <IconButton
      label={label}
      size="icon-sm"
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
      className="text-muted-foreground aria-pressed:bg-primary/15 aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-primary/50"
    >
      {children}
    </IconButton>
  );
}

function SearchBar({ panel }: { panel: SearchPanel }) {
  // Drawn again on each change of the editor's text, selection or query: its count follows.
  useSyncExternalStore(panel.subscribe, panel.snapshot);
  const view = panel.view;
  const state = view.state;
  const query = getSearchQuery(state);
  const editable = !state.readOnly;
  const [replacing, setReplacing] = useState(false);
  const countId = useId();
  const invalid = query.search !== "" && !query.valid;
  const found = query.valid && query.search !== "";

  const commit = (
    change: Partial<
      Pick<SearchQuery, "search" | "caseSensitive" | "regexp" | "wholeWord" | "replace">
    >,
  ) => {
    const next = new SearchQuery({
      search: query.search,
      caseSensitive: query.caseSensitive,
      regexp: query.regexp,
      wholeWord: query.wholeWord,
      replace: query.replace,
      literal: query.literal,
      ...change,
    });
    if (!next.eq(query)) view.dispatch({ effects: setSearchQuery.of(next) });
  };

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Its keys of the editor (Échap closes, F3 and Ctrl G go on, Ctrl F selects the field).
    if (runScopeHandlers(view, event.nativeEvent, "search-panel")) {
      event.preventDefault();
      return;
    }
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (event.target.name === "replace") replaceNext(view);
    else (event.shiftKey ? findPrevious : findNext)(view);
  };

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the keys of its fields
    <div role="search" onKeyDown={keyDown} className="flex flex-col gap-1 px-1.5 py-1 font-sans">
      <div className="flex flex-wrap items-center gap-0.5">
        {editable && (
          <IconButton
            label="Remplacer"
            title={replacing ? "Masquer le remplacement" : "Remplacer"}
            size="icon-sm"
            aria-expanded={replacing}
            onClick={() => setReplacing(!replacing)}
          >
            {replacing ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          </IconButton>
        )}
        <Input
          name="search"
          main-field="true"
          value={query.search}
          onChange={(event) => commit({ search: event.target.value })}
          placeholder="Chercher"
          aria-label="Chercher"
          aria-describedby={countId}
          aria-invalid={invalid || undefined}
          autoComplete="off"
          spellCheck={false}
          className="mr-1 h-7 min-w-32 flex-1 font-mono text-xs md:text-xs"
        />
        <Toggle
          label="Respecter la casse"
          pressed={query.caseSensitive}
          onPressedChange={(caseSensitive) => commit({ caseSensitive })}
        >
          <CaseSensitive aria-hidden />
        </Toggle>
        <Toggle
          label="Mot entier"
          pressed={query.wholeWord}
          onPressedChange={(wholeWord) => commit({ wholeWord })}
        >
          <WholeWord aria-hidden />
        </Toggle>
        <Toggle
          label="Expression régulière"
          pressed={query.regexp}
          onPressedChange={(regexp) => commit({ regexp })}
        >
          <Regex aria-hidden />
        </Toggle>
        <span
          id={countId}
          className={cn(
            "min-w-20 px-1.5 text-center text-xs whitespace-nowrap text-muted-foreground tabular-nums",
            invalid && "text-destructive",
          )}
        >
          {countLabel(state, query)}
        </span>
        <IconButton
          label="Occurrence précédente"
          title="Occurrence précédente (Maj Entrée)"
          size="icon-sm"
          disabled={!found}
          onClick={() => findPrevious(view)}
        >
          <ChevronUp aria-hidden />
        </IconButton>
        <IconButton
          label="Occurrence suivante"
          title="Occurrence suivante (Entrée)"
          size="icon-sm"
          disabled={!found}
          onClick={() => findNext(view)}
        >
          <ChevronDown aria-hidden />
        </IconButton>
        <IconButton
          label="Sélectionner toutes les occurrences"
          size="icon-sm"
          disabled={!found}
          onClick={() => selectMatches(view)}
        >
          <SquareDashedText aria-hidden />
        </IconButton>
        <IconButton
          label="Fermer la recherche"
          title="Fermer la recherche (Échap)"
          size="icon-sm"
          onClick={() => closeSearchPanel(view)}
        >
          <X aria-hidden />
        </IconButton>
      </div>
      {editable && replacing && (
        <div className="flex flex-wrap items-center gap-0.5 pl-7.5 pointer-coarse:pl-11.5">
          <Input
            name="replace"
            value={query.replace}
            onChange={(event) => commit({ replace: event.target.value })}
            placeholder="Remplacer par"
            aria-label="Remplacer par"
            autoComplete="off"
            spellCheck={false}
            className="mr-1 h-7 min-w-32 flex-1 font-mono text-xs md:text-xs"
          />
          <IconButton
            label="Remplacer"
            title="Remplacer l'occurrence (Entrée)"
            size="icon-sm"
            disabled={!found}
            onClick={() => replaceNext(view)}
          >
            <Replace aria-hidden />
          </IconButton>
          <IconButton
            label="Tout remplacer"
            size="icon-sm"
            disabled={!found}
            onClick={() => replaceAll(view)}
          >
            <ReplaceAll aria-hidden />
          </IconButton>
        </div>
      )}
    </div>
  );
}

/** The panel, as CodeMirror asks for one: a React root of its own in its element. */
class SearchPanel implements Panel {
  readonly dom = document.createElement("div");
  readonly top = true;
  private readonly root: Root;
  private version = 0;
  private readonly listeners = new Set<() => void>();

  constructor(readonly view: EditorView) {
    this.dom.className = "cm-find";
    this.root = createRoot(this.dom);
    // Drawn before CodeMirror mounts it: `openSearchPanel` focuses its field (`main-field`) then.
    flushSync(() => this.root.render(<SearchBar panel={this} />));
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly snapshot = () => this.version;

  mount() {
    this.dom.querySelector<HTMLInputElement>("[main-field]")?.select();
  }

  update(update: ViewUpdate) {
    if (
      update.docChanged ||
      update.selectionSet ||
      update.startState.readOnly !== update.state.readOnly ||
      getSearchQuery(update.startState) !== getSearchQuery(update.state)
    ) {
      this.version += 1;
      for (const listener of this.listeners) listener();
    }
  }

  destroy() {
    // Closed in an update of the editor, which may run while React renders: unmounted after.
    const root = this.root;
    queueMicrotask(() => root.unmount());
  }
}

/** Search in an editor, its panel ours, at its top. */
export function searchPanel(): Extension {
  return search({ top: true, createPanel: (view) => new SearchPanel(view) });
}
