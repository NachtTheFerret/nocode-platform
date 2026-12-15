import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { searchRepository } from "#src/api/generated/api";
import type { RepositorySearchResult } from "#src/api/generated/api.schemas";
import { fileIconOf } from "#src/components/file-explorer";
import { repositoryRefusal } from "#src/components/repository-settings";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import type { CodeTarget } from "#src/components/use-code-commands";
import { i18n } from "#src/i18n/i18n";
import { fileName, folderOf } from "#src/lib/files";
import { cn } from "#src/lib/utils";

/** How the text is matched: each an option of the field, off at first. */
interface Options {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

/**
 * The options beside the field, as VS Code shows them, each with Alt and a letter while the field
 * has the focus: the key, not the character, as Option and a letter types one on a Mac.
 */
const OPTIONS = [
  { name: "caseSensitive", text: "Aa", code: "KeyC" },
  { name: "wholeWord", text: "ab", code: "KeyW" },
  { name: "regex", text: ".*", code: "KeyR" },
] as const;

/** The longest text the server searches. */
const LONGEST = 200;
/** The wait after a key before the search starts: one search for a word typed, not one a letter. */
const DEBOUNCE_MS = 300;

/** Why a regular expression does not read, without what the browser writes before it. */
function regexError(query: string) {
  try {
    // As the executor reads it (`patternOf`): with `u`, a pattern means the same on both sides.
    new RegExp(query, "u");
    return undefined;
  } catch (error) {
    return (error as Error).message.replace(/^Invalid regular expression: \/.*\/[a-z]*: /s, "");
  }
}

/** What asks the panel for the focus: Ctrl Maj F, with the text selected in the code if any. */
export interface SearchRequest {
  /** A new one at each request, so that the same text asked twice still takes the focus. */
  id: number;
  text?: string | undefined;
}

/**
 * The search in the files of a branch (Ctrl Maj F, maquette V3-recherche): a text or a regular
 * expression, matched by the executor in the files of the branch with its drafts in place of
 * theirs, the lines found grouped by file. A line opens its file at its first match.
 */
export function SearchPanel({
  projectId,
  branch,
  stamp,
  request,
  onOpen,
}: {
  projectId: string;
  branch: string;
  /** Changes when the drafts of the branch, or its head, do: the search is done again. */
  stamp: string;
  request: SearchRequest | undefined;
  onOpen: (path: string, at: CodeTarget) => void;
}) {
  const { t } = useTranslation("editor");
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Options>({
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  });
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const statusId = useId();

  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  // Ctrl Maj F: the text selected in the code, searched at once; then the field, its text selected
  // to be typed over.
  const [handled, setHandled] = useState(request);
  if (request !== handled) {
    setHandled(request);
    if (request?.text !== undefined) {
      setTyped(request.text);
      setQuery(request.text);
    }
  }
  useEffect(() => {
    if (!request) return;
    field.current?.focus();
    field.current?.select();
  }, [request]);

  const invalid = options.regex && query !== "" ? regexError(query) : undefined;
  const search = useQuery({
    queryKey: ["searchRepository", projectId, branch, query, options, stamp],
    queryFn: ({ signal }) => searchRepository(projectId, { branch, query, ...options }, { signal }),
    enabled: query !== "" && invalid === undefined,
    // The lines found stay while the next search runs: a letter typed does not empty the list.
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const toggle = (name: keyof Options) =>
    setOptions((current) => ({ ...current, [name]: !current[name] }));

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      // At once, without the wait.
      setQuery(typed);
      return;
    }
    const option = OPTIONS.find((known) => known.code === event.code);
    if (option && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      toggle(option.name);
    }
  };

  const shown = query !== "" && invalid === undefined ? search.data : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-1.5 border-b p-2">
        <div className="flex items-center gap-1">
          <Input
            ref={field}
            type="search"
            aria-label={t("search.label")}
            placeholder={t("search.placeholder")}
            maxLength={LONGEST}
            spellCheck={false}
            autoComplete="off"
            value={typed}
            aria-invalid={invalid !== undefined || undefined}
            aria-describedby={statusId}
            className="h-7 font-mono text-xs md:text-xs"
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={onKeyDown}
          />
          {OPTIONS.map((option) => (
            <IconButton
              key={option.name}
              label={t(`search.options.${option.name}`)}
              title={`${t(`search.options.${option.name}`)} (Alt ${option.code.slice(3)})`}
              aria-keyshortcuts={`Alt+${option.code.slice(3)}`}
              aria-pressed={options[option.name]}
              className="font-mono text-xs aria-pressed:bg-primary/15 aria-pressed:text-foreground aria-pressed:inset-ring-1 aria-pressed:inset-ring-primary/50"
              onClick={() => toggle(option.name)}
            >
              {option.text}
            </IconButton>
          ))}
        </div>
        <p
          id={statusId}
          role="status"
          className={cn(
            "text-xs",
            invalid !== undefined || (search.isError && !shown)
              ? "text-destructive"
              : "text-muted-foreground",
          )}
        >
          {statusOf({ query, invalid, search, shown })}
        </p>
        {shown && <Notices result={shown} />}
      </div>
      {shown && shown.files.length > 0 && (
        <ul
          aria-label={t("search.lines")}
          className={cn(
            "min-h-0 flex-1 overflow-auto py-1 transition-opacity duration-fast",
            search.isPlaceholderData && "opacity-60",
          )}
        >
          {shown.files.map((file) => (
            <FileResult
              key={file.path}
              file={file}
              icon={fileIconOf(fileName(file.path))}
              open={!closed.has(file.path)}
              onToggle={() =>
                setClosed((current) => {
                  const next = new Set(current);
                  if (next.has(file.path)) next.delete(file.path);
                  else next.add(file.path);
                  return next;
                })
              }
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** What the search says under the field: what it found, or why it found nothing. */
function statusOf({
  query,
  invalid,
  search,
  shown,
}: {
  query: string;
  invalid: string | undefined;
  search: { isError: boolean; error: unknown; isFetching: boolean };
  shown: RepositorySearchResult | undefined;
}) {
  if (query === "") {
    return i18n.t("editor:search.hint");
  }
  if (invalid !== undefined) {
    return i18n.t("editor:search.invalid", { reason: invalid });
  }
  if (!shown) {
    return search.isError
      ? i18n.t("editor:search.failed", { reason: repositoryRefusal(search.error) })
      : i18n.t("editor:search.searching");
  }
  if (shown.timedOut) {
    return i18n.t("editor:search.timedOut");
  }
  if (shown.files.length === 0) {
    return i18n.t("editor:search.none");
  }
  const found = shown.files.reduce(
    (sum, file) => sum + file.lines.reduce((count, line) => count + line.ranges.length, 0),
    0,
  );
  return i18n.t("editor:search.found", {
    count: found,
    files: i18n.t("editor:files.count", { count: shown.files.length }),
  });
}

/** What the result leaves out: lines past the limit, files not read. */
function Notices({ result }: { result: RepositorySearchResult }) {
  const { t } = useTranslation("editor");
  const notes = [
    result.truncated && t("search.truncated"),
    result.partial && t("search.partial"),
  ].filter((note) => note !== false);
  if (notes.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-status-waiting">
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

type FileFound = RepositorySearchResult["files"][number];
type LineFound = FileFound["lines"][number];

/** A file and its lines found: its name, its folder, whether it is a draft, how many lines. */
function FileResult({
  file,
  icon: Icon,
  open,
  onToggle,
  onOpen,
}: {
  file: FileFound;
  icon: LucideIcon;
  open: boolean;
  onToggle: () => void;
  onOpen: (path: string, at: CodeTarget) => void;
}) {
  const { t } = useTranslation("editor");
  const folder = folderOf(file.path);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        title={file.path}
        className="flex w-full items-center gap-1.5 py-0.5 pr-2 pl-1.5 text-left text-sm outline-none select-none hover:bg-row-hover focus-visible:bg-row-focus focus-visible:inset-ring-2 focus-visible:inset-ring-ring pointer-coarse:min-h-11"
        onClick={onToggle}
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-base",
            open && "rotate-90",
          )}
        />
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="shrink-0">{fileName(file.path)}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{folder}</span>
        {file.draft && (
          <span className="shrink-0 text-xs text-status-waiting">{t("drafts.one")}</span>
        )}
        <span className="shrink-0 rounded bg-muted px-1.5 font-mono text-xs text-muted-foreground">
          {file.lines.length}
        </span>
      </button>
      {open && (
        <ul>
          {file.lines.map((line) => (
            <li key={line.line}>
              <button
                type="button"
                className="flex w-full items-baseline gap-2 py-0.5 pr-2 pl-6 text-left font-mono text-xs outline-none hover:bg-row-hover focus-visible:bg-row-focus focus-visible:inset-ring-2 focus-visible:inset-ring-ring pointer-coarse:min-h-11"
                onClick={() =>
                  onOpen(file.path, {
                    line: line.line,
                    character: line.offset + (line.ranges[0]?.from ?? 0),
                  })
                }
              >
                <span className="w-8 shrink-0 text-right text-muted-foreground">{line.line}</span>
                <span className="min-w-0 flex-1 truncate whitespace-pre">
                  <Marked line={line} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * A line found, its matches marked: its indent left out, unless a match is in it, and « … » before
 * it when the line was cut.
 */
function Marked({ line }: { line: LineFound }) {
  const indent = line.text.length - line.text.trimStart().length;
  const start = Math.min(indent, line.ranges[0]?.from ?? indent);
  const parts: ReactNode[] = [];
  let at = start;
  for (const range of line.ranges) {
    if (range.from > at) parts.push(line.text.slice(at, range.from));
    parts.push(
      <mark key={range.from} className="rounded-xs bg-status-waiting/35 text-foreground">
        {line.text.slice(range.from, range.to)}
      </mark>,
    );
    at = range.to;
  }
  parts.push(line.text.slice(at));
  return (
    <>
      {line.offset > 0 && <span className="text-muted-foreground">… </span>}
      {parts}
    </>
  );
}
