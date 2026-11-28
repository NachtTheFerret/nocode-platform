import { Menu } from "@base-ui/react/menu";
import type { IndexedWorkflow } from "@repo/element-index";
import {
  Bold,
  Code,
  Globe,
  Heading,
  Italic,
  Link2,
  List,
  ListOrdered,
  Route,
  SquareCode,
  Workflow,
  Zap,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Markdown } from "#src/components/markdown";
import { type MakeEdit, useCommit } from "#src/components/organigram/part-settings";
import { FieldError } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { cn } from "#src/lib/utils";

// The documentation of a workflow (maquette V2-workflow-reglages, onglet Documentation): its
// description in Markdown, typed beside its preview, written in its `@Workflow({ description })`
// a moment after the typing stops, and when the field is left. Its links can name the workflows,
// the routes and the events of the project (`workflow:…`, `route:…`, `event:…`).

/** What a link of the documentation can name in the project. */
export interface DocumentationTargets {
  workflows: { slug: string; name?: string | undefined }[];
  routes: { method: string; path: string; slug?: string | undefined }[];
  events: string[];
}

/** How long the typing stops before what is typed is written. */
const PAUSE_MS = 800;

/**
 * The documentation of a workflow: its source with a bar of the marks it knows, and its preview.
 * Read only on a protected branch, or when its description is written in code.
 */
export function WorkflowDocumentation({
  workflow,
  index,
  targets,
  readOnly,
  onEdit,
}: {
  workflow: IndexedWorkflow;
  /** Its place among the workflows of its file. */
  index: number;
  targets: DocumentationTargets;
  readOnly: string | undefined;
  onEdit: MakeEdit;
}) {
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const current = workflow.description ?? "";
  const [draft, setDraft] = useState(current);
  // What the field holds now, even before it is drawn again: a blur right after a link put in by
  // the menu writes the link, not the text before it.
  const latest = useRef(current);
  // What this field wrote, as the code reads it back (without its last line ends): when the code
  // says one of them, it is this field's own writing coming back, maybe an older one while a newer
  // is on its way, and what is typed stays. Anything else comes from elsewhere (the Code view, a
  // draft given up) and takes the field.
  const wrote = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inCode = workflow.asCode?.description;
  const disabled = readOnly !== undefined || inCode !== undefined;
  const { busy, error, commit } = useCommit<string>({
    current,
    disabled,
    onCommit: (description) =>
      onEdit({ kind: "workflow-description", workflow: index, description }),
    onSync: () => {
      if (wrote.current.has(current)) return;
      clearTimeout(timer.current);
      wrote.current.clear();
      latest.current = current;
      setDraft(current);
    },
  });
  const write = (text = latest.current) => {
    clearTimeout(timer.current);
    wrote.current.add(text.trimEnd());
    commit(text, text.trimEnd());
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (text: string) => {
    latest.current = text;
    setDraft(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => write(text), PAUSE_MS);
  };

  /** Puts `text` in place of the selection, as typing would: Ctrl Z takes it back. */
  const insert = (text: string, select?: [number, number]) => {
    const field = area.current;
    if (!field || disabled) return;
    const start = field.selectionStart;
    field.focus();
    // `insertText` keeps the history of the field; a browser without it gets the text set.
    if (!document.execCommand("insertText", false, text)) {
      const end = field.selectionEnd;
      change(field.value.slice(0, start) + text + field.value.slice(end));
    }
    if (select) {
      requestAnimationFrame(() => field.setSelectionRange(start + select[0], start + select[1]));
    }
  };
  /** Around the selection: `before` and `after`, or around a word to replace when none. */
  const surround = (before: string, after: string, placeholder: string) => {
    const field = area.current;
    if (!field) return;
    const chosen = field.value.slice(field.selectionStart, field.selectionEnd);
    const inner = chosen || placeholder;
    insert(`${before}${inner}${after}`, [before.length, before.length + inner.length]);
  };
  /** At the start of each line of the selection: `prefix` (`## `, `- `, `1. `). */
  const prefixLines = (prefix: (line: number) => string) => {
    const field = area.current;
    if (!field) return;
    const from = field.value.lastIndexOf("\n", field.selectionStart - 1) + 1;
    const end = field.value.indexOf("\n", field.selectionEnd);
    const to = end === -1 ? field.value.length : end;
    const lines = field.value.slice(from, to).split("\n");
    field.setSelectionRange(from, to);
    insert(lines.map((line, at) => `${prefix(at)}${line}`).join("\n"));
  };
  const link = (label: string, href: string) => {
    const field = area.current;
    if (!field) return;
    const chosen = field.value.slice(field.selectionStart, field.selectionEnd);
    insert(`[${chosen || label}](${href})`);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="toolbar"
        aria-label="Mise en forme"
        aria-controls={id}
        className="flex flex-wrap items-center gap-0.5 border-b px-2 py-1"
      >
        <IconButton label="Titre" disabled={disabled} onClick={() => prefixLines(() => "## ")}>
          <Heading aria-hidden />
        </IconButton>
        <IconButton label="Gras" disabled={disabled} onClick={() => surround("**", "**", "gras")}>
          <Bold aria-hidden />
        </IconButton>
        <IconButton
          label="Italique"
          disabled={disabled}
          onClick={() => surround("*", "*", "italique")}
        >
          <Italic aria-hidden />
        </IconButton>
        <IconButton label="Code" disabled={disabled} onClick={() => surround("`", "`", "code")}>
          <Code aria-hidden />
        </IconButton>
        <LinkMenu targets={targets} disabled={disabled} onLink={link} />
        <IconButton label="Liste" disabled={disabled} onClick={() => prefixLines(() => "- ")}>
          <List aria-hidden />
        </IconButton>
        <IconButton
          label="Liste numérotée"
          disabled={disabled}
          onClick={() => prefixLines((line) => `${line + 1}. `)}
        >
          <ListOrdered aria-hidden />
        </IconButton>
        <IconButton
          label="Bloc de code"
          disabled={disabled}
          onClick={() => surround("```\n", "\n```", "code")}
        >
          <SquareCode aria-hidden />
        </IconButton>
        <span role="status" className="ml-auto px-2 text-xs text-muted-foreground">
          {busy ? "Écriture…" : "Markdown"}
        </span>
      </div>
      {inCode !== undefined && (
        <p className="border-b px-4 py-2 text-xs text-muted-foreground">
          Écrite en code : <code className="font-mono break-all">{inCode}</code>. Modifiez-la dans
          la vue Code.
        </p>
      )}
      {readOnly !== undefined && (
        <p className="border-b px-4 py-2 text-xs text-muted-foreground">
          Lecture seule : {readOnly}.
        </p>
      )}
      <div className="grid min-h-0 flex-1 grid-rows-2 md:grid-cols-2 md:grid-rows-1">
        <div className="flex min-h-0 flex-col border-b md:border-r md:border-b-0">
          <label
            htmlFor={id}
            className="px-4 pt-3 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase"
          >
            Source
          </label>
          <textarea
            ref={area}
            id={id}
            value={draft}
            readOnly={disabled}
            spellCheck
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            placeholder="# Ce que fait ce workflow"
            className="min-h-0 flex-1 resize-none bg-transparent px-4 py-2 font-mono text-sm leading-relaxed outline-none"
            onChange={(event) => change(event.target.value)}
            onBlur={() => write()}
          />
          <FieldError id={`${id}-error`} className="px-4 pb-2 text-xs">
            {error}
          </FieldError>
        </div>
        <div className="flex min-h-0 flex-col overflow-auto" data-scroll="">
          <h2 className="px-4 pt-3 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">
            Aperçu
          </h2>
          <div className="px-4 py-2">
            {draft.trim() === "" ? (
              <p className="text-sm text-muted-foreground">Pas encore de documentation.</p>
            ) : (
              <Markdown source={draft} level={2} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The menu « Lien »: an element of the project, or an address of the web. */
function LinkMenu({
  targets,
  disabled,
  onLink,
}: {
  targets: DocumentationTargets;
  disabled: boolean;
  onLink: (label: string, href: string) => void;
}) {
  const group = (label: string, children: React.ReactNode) => (
    <Menu.Group>
      <Menu.GroupLabel className="px-3 pt-2 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">
        {label}
      </Menu.GroupLabel>
      {children}
    </Menu.Group>
  );
  const item = (
    key: string,
    Icon: typeof Zap,
    label: string,
    hint: string | undefined,
    href: string,
  ) => (
    <Menu.Item key={key} className={cn(menuItem, "gap-2")} onClick={() => onLink(label, href)}>
      <Icon aria-hidden className="size-3.5 text-muted-foreground" />
      <span className="shrink-0 font-mono text-xs">{label}</span>
      {hint && (
        <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{hint}</span>
      )}
    </Menu.Item>
  );
  return (
    <MenuRoot>
      <Menu.Trigger disabled={disabled} render={<IconButton label="Lien" disabled={disabled} />}>
        <Link2 aria-hidden />
      </Menu.Trigger>
      <MenuPopup className="max-h-96 w-80 overflow-y-auto">
        {targets.workflows.length > 0 &&
          group(
            "Workflows",
            targets.workflows.map((workflow) =>
              item(
                `w:${workflow.slug}`,
                Workflow,
                workflow.slug,
                workflow.name,
                `workflow:${workflow.slug}`,
              ),
            ),
          )}
        {targets.routes.length > 0 &&
          group(
            "Routes",
            targets.routes.map((route) =>
              item(
                `r:${route.method} ${route.path}`,
                Route,
                `${route.method} ${route.path}`,
                route.slug,
                `route:${route.method}:${route.path}`,
              ),
            ),
          )}
        {targets.events.length > 0 &&
          group(
            "Événements",
            targets.events.map((event) =>
              item(`e:${event}`, Zap, event, undefined, `event:${event}`),
            ),
          )}
        <Menu.Separator className="my-1 h-px bg-border" />
        <Menu.Item className={cn(menuItem, "gap-2")} onClick={() => onLink("texte", "https://")}>
          <Globe aria-hidden className="size-3.5 text-muted-foreground" />
          Adresse web…
        </Menu.Item>
      </MenuPopup>
    </MenuRoot>
  );
}
