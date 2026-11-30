import { Menu } from "@base-ui/react/menu";
import { Toolbar } from "@base-ui/react/toolbar";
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
  Search,
  SquareCode,
} from "lucide-react";
import {
  type RefObject,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ELEMENT_LINKS, elementHref, type LinkTargets } from "#src/components/element-links";
import { Markdown } from "#src/components/markdown";
import { type MakeEdit, useCommit } from "#src/components/organigram/part-settings";
import { buttonVariants } from "#src/components/ui/button";
import { FieldError } from "#src/components/ui/field";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { Status } from "#src/components/ui/status";
import { announce } from "#src/lib/announce";
import { fileName } from "#src/lib/files";
import { useHoldUnload } from "#src/lib/hold-unload";

// The documentation of a workflow (maquette V2-workflow-reglages, onglet Documentation): its
// description in Markdown, typed beside its preview, written in its `@Workflow({ description })`
// a moment after the typing stops, when the field is left, and when the pane goes. A workflow
// written with `defineWorkflow` takes none: its type has no description. Its links can name the
// workflows, the routes and the events of the project (#src/components/element-links).

/** How long the typing stops before what is typed is written. */
const PAUSE_MS = 800;

/** The address a link to the web starts with, chosen for the viewer to type over. */
const WEB = "https://";

/**
 * Whether the documentation of a workflow shows its source and its bar: not for `defineWorkflow`,
 * nor for a description written in code, which it only says.
 */
export const showsSource = (workflow: IndexedWorkflow) =>
  workflow.form !== "define" && workflow.asCode?.description === undefined;

/**
 * The documentation of a workflow: its source with a bar of the marks it knows, and its preview.
 * Read only on a protected branch; said, not shown, when its description is written in code, or
 * when the workflow is written with `defineWorkflow`.
 */
export function WorkflowDocumentation({
  workflow,
  index,
  targets,
  locked,
  onEdit,
}: {
  workflow: IndexedWorkflow;
  /** Its place among the workflows of its file. */
  index: number;
  /** What a link can name in the project. */
  targets: LinkTargets;
  /** Nothing is written here now: the file is read only, or a merge is on its way. */
  locked: boolean;
  onEdit: MakeEdit;
}) {
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const current = workflow.description ?? "";
  // What the code says as the writer writes it: without the line ends and spaces that end it. A
  // field left as the code says it writes nothing, whatever ends it there.
  const said = current.trimEnd();
  const [draft, setDraft] = useState(current);
  // Each key shows in the source at once; the preview follows when it can.
  const preview = useDeferredValue(draft);
  // What the field holds now, even before it is drawn again: a blur right after a link put in by
  // the menu writes the link, not the text before it.
  const latest = useRef(current);
  // What this field's writes sent, in the order sent, as the code reads it back: when the code
  // says one of them, it is this field's own writing coming back, maybe an older one while a newer
  // is on its way, and what is typed stays; those sent before it can no longer come back. Anything
  // else comes from elsewhere (the Code view, a draft given up, a merge) and takes the field. A
  // text queued behind a write on its way, then dropped, was never sent: not here.
  const wrote = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Something typed waits to be written: the pause runs, or the menu « Lien » is open.
  const waits = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const wait = (now: boolean) => {
    waits.current = now;
    setWaiting(now);
  };
  // The menu « Lien » is open: what waits is written with the link it puts in, or once it closes.
  const linking = useRef(false);
  const inCode = workflow.asCode?.description;
  // The engine's `defineWorkflow` takes no description: the writer refuses one there.
  const defined = workflow.form === "define";
  const disabled = locked || inCode !== undefined || defined;
  const { busy, error, commit } = useCommit<string>({
    current: said,
    disabled,
    // Called as the write goes out: at once, or once the write before it lands.
    onCommit: (description) => {
      wrote.current.push(description.trimEnd());
      return onEdit({ kind: "workflow-description", workflow: index, description });
    },
    onSync: () => {
      // Called in a render, twice in StrictMode: the second call finds what the first kept.
      const at = wrote.current.indexOf(said);
      if (at !== -1) {
        wrote.current = wrote.current.slice(at);
        return;
      }
      clearTimeout(timer.current);
      wrote.current = [];
      wait(false);
      latest.current = current;
      setDraft(current);
    },
  });
  const write = (text = latest.current) => {
    clearTimeout(timer.current);
    // Locked (a merge on its way): « Fusionner » left the source first, and what it held is in the
    // merge. What waits all the same (the menu « Lien » open as it locked) is written once the lock
    // lifts.
    if (disabled) return;
    wait(false);
    commit(text, text.trimEnd());
  };
  // The pane goes (another file, Back) with something waiting: written all the same, the edit
  // lands in the draft of the file, and is said; under a merge's lock it cannot be, and its loss
  // is said. The pause writes by it too: by the latest render, in the code as it is then, never by
  // the one where the key was typed, before a lock.
  const flush = useRef(write);
  // The file, to name it once the pane is gone.
  const named = useRef(workflow.path);
  useEffect(() => {
    flush.current = write;
    named.current = workflow.path;
  });
  // Locked (a merge on its way), the pause stops, in the commit that locks: what it would write
  // would go in the code of before the merge. Once the lock lifts, it starts again.
  useLayoutEffect(() => {
    clearTimeout(timer.current);
    if (!disabled && waits.current && !linking.current) {
      timer.current = setTimeout(() => flush.current(), PAUSE_MS);
    }
  }, [disabled]);
  useEffect(
    () => () => {
      if (!waits.current) return;
      flush.current();
      // Still waiting: locked, it could not be written, and no lift comes once the pane is gone.
      if (waits.current) {
        announce(
          `La documentation tapée pendant la fusion de ${fileName(named.current)} n'a pas pu s'écrire : tapez-la de nouveau.`,
        );
      }
    },
    [],
  );
  // Closing the browser tab while something waits asks first, as the code does.
  useHoldUnload(waiting);
  const change = (text: string) => {
    latest.current = text;
    setDraft(text);
    wait(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush.current(), PAUSE_MS);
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
    const text = field.value.slice(field.selectionStart, field.selectionEnd) || label;
    // An address of the web is chosen: what is typed next takes its place.
    const address = text.length + 3;
    insert(`[${text}](${href})`, href === WEB ? [address, address + WEB.length] : undefined);
  };
  const linkMenu = (open: boolean, linked: boolean) => {
    linking.current = open;
    if (open) {
      // The pause waits for the link: it is written with it.
      clearTimeout(timer.current);
    } else if (!linked && waits.current) {
      write();
    }
  };

  if (defined) {
    return (
      <p className="px-4 py-3 text-sm text-muted-foreground">
        Un workflow écrit avec <code className="font-mono">defineWorkflow(…)</code> ne prend pas de
        documentation : son type n'a pas de <code className="font-mono">description</code>. Pour le
        documenter, écrivez-le en classe <code className="font-mono">@Workflow(…)</code> dans la vue
        Code.
      </p>
    );
  }
  if (inCode !== undefined) {
    return (
      <p className="px-4 py-3 text-sm text-muted-foreground">
        Écrite en code : <code className="font-mono break-all">{inCode}</code>. L'aperçu ne la
        montre pas : modifiez-la dans la vue Code.
      </p>
    );
  }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {/* A press in the bar leaves the focus in the source: what it puts in is written once, with
          what was typed before it. Not in the menu « Lien », in a portal: its search takes the
          mouse, to place the caret or choose the text, and keeps its caret as the focus comes
          back to it from the menu, where the bar would choose all of its text, which the next key
          would replace. */}
      <Toolbar.Root
        ref={bar}
        aria-label="Mise en forme"
        aria-controls={id}
        disabled={disabled}
        className="flex flex-wrap items-center gap-0.5 border-b px-2 py-1"
        onMouseDown={(event) => {
          if (event.currentTarget.contains(event.target as Node)) event.preventDefault();
        }}
        onFocus={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) event.preventBaseUIHandler();
        }}
        onBlur={(event) => {
          // The field is left through its bar (Maj Tab to the tabs, to « Fusionner », to
          // « Abandonner le brouillon »): what waits is written, as when the source is left, before
          // anything there can read the code. Not back to the source, nor within the bar, nor into
          // the menu « Lien », which writes it once it closes.
          const into = event.relatedTarget;
          if (linking.current || into === area.current) return;
          if (into !== null && event.currentTarget.contains(into)) return;
          if (waits.current) write();
        }}
      >
        <FormatButton label="Titre" onClick={() => prefixLines(() => "## ")}>
          <Heading aria-hidden />
        </FormatButton>
        <BarSeparator />
        <FormatButton label="Gras" onClick={() => surround("**", "**", "gras")}>
          <Bold aria-hidden />
        </FormatButton>
        <FormatButton label="Italique" onClick={() => surround("*", "*", "italique")}>
          <Italic aria-hidden />
        </FormatButton>
        <FormatButton label="Code" onClick={() => surround("`", "`", "code")}>
          <Code aria-hidden />
        </FormatButton>
        <LinkMenu targets={targets} field={area} onLink={link} onOpenChange={linkMenu} />
        <BarSeparator />
        <FormatButton label="Liste" onClick={() => prefixLines(() => "- ")}>
          <List aria-hidden />
        </FormatButton>
        <FormatButton
          label="Liste numérotée"
          onClick={() => prefixLines((line) => `${line + 1}. `)}
        >
          <ListOrdered aria-hidden />
        </FormatButton>
        <BarSeparator />
        <FormatButton label="Bloc de code" onClick={() => surround("```\n", "\n```", "code")}>
          <SquareCode aria-hidden />
        </FormatButton>
        {/* Not a live region: the header of the pane says the draft saved, and an error is said
            under the source. */}
        <span className="ml-auto px-2 text-xs text-muted-foreground">
          {busy ? "Écriture…" : "Markdown"}
        </span>
      </Toolbar.Root>
      <div className="grid min-h-0 flex-1 grid-rows-2 @2xl:grid-cols-2 @2xl:grid-rows-1">
        <div className="flex min-h-0 flex-col border-b has-[textarea:focus-visible]:inset-ring-2 has-[textarea:focus-visible]:inset-ring-ring @2xl:border-r @2xl:border-b-0">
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
            placeholder={disabled ? undefined : "# Ce que fait ce workflow"}
            className="min-h-0 flex-1 resize-none bg-transparent px-4 py-2 font-mono text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
            onChange={(event) => change(event.target.value)}
            onBlur={(event) => {
              // Into its bar or its menu of links: what they put in is written with what waits.
              const into = event.relatedTarget;
              if (linking.current || (into !== null && bar.current?.contains(into))) return;
              write();
            }}
          />
          <FieldError id={`${id}-error`} className="px-4 pb-2 text-xs">
            {error}
          </FieldError>
        </div>
        {/* A stop of the keyboard, which scrolls a long documentation: what it shows holds none. */}
        <div
          role="region"
          aria-labelledby={`${id}-preview`}
          tabIndex={0}
          className="flex min-h-0 flex-col overflow-auto outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
          data-scroll=""
        >
          <h2
            id={`${id}-preview`}
            className="px-4 pt-3 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase"
          >
            Aperçu
          </h2>
          <div className="px-4 py-2">
            {preview.trim() === "" ? (
              <p className="text-sm text-muted-foreground">Pas encore de documentation.</p>
            ) : (
              // Its headings come under « Aperçu ».
              <Markdown source={preview} level={3} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A button of the bar: an icon, named by `label`, for a screen reader and a tooltip. */
function FormatButton({
  label,
  ...props
}: Omit<Toolbar.Button.Props, "className" | "aria-label" | "title"> & { label: string }) {
  return (
    <Toolbar.Button
      aria-label={label}
      title={label}
      className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
      {...props}
    />
  );
}

function BarSeparator() {
  return <Toolbar.Separator className="mx-1 h-4 w-px bg-border" />;
}

const GROUP_LABEL =
  "px-2 pt-2 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase";

/** The row of a link to the web, which the search of elements keeps whatever is typed. */
const WEB_ROW = "Adresse web…";

/** What the search of « Lien » finds a row of an element by: its name, then what tells it apart. */
const rowLabel = (name: string, hint: string | undefined) =>
  hint === undefined ? name : `${name}\n${hint}`;

/**
 * The menu « Lien »: an element of the project, found in a search at its top by its name or by
 * what its row says beside it (a workflow's name, a route's workflow), or an address of the web,
 * in sight under them whatever is typed. What is typed in the search keeps the rows that hold it,
 * in their name or in what tells them apart, not across the two; the first of them is chosen, or
 * « Adresse web… » when no element holds it. The arrows move among them, Entrée puts the link of
 * the one chosen in, Échap closes the menu, Tab leaves it. Closed, it gives the focus back to the
 * source, the caret after the link put in.
 */
function LinkMenu({
  targets,
  field,
  onLink,
  onOpenChange,
}: {
  targets: LinkTargets;
  /** Where the focus goes back once the menu closes. */
  field: RefObject<HTMLTextAreaElement | null>;
  onLink: (label: string, href: string) => void;
  /** Opened, or closed with a link put in or not. */
  onOpenChange: (open: boolean, linked: boolean) => void;
}) {
  const headingId = useId();
  // A link put in. Set in the row's click, before Base UI closes the menu (after the row's own
  // handler) and before the link goes in, which may close it as it takes the focus.
  const chosen = useRef(false);
  const pick = (label: string, href: string) => {
    chosen.current = true;
    onLink(label, href);
  };
  // The search, given back empty as the menu closes.
  const [query, setQuery] = useState("");
  // Base UI's own match: case, accents and punctuation aside, a space too. Each part of a row on
  // its own, so that the end of a slug and the start of its name (« order P… ») never make one.
  const { contains } = Menu.useFilter();
  const matches = useCallback(
    (text: string, search: string) => text.split("\n").some((part) => contains(part, search)),
    [contains],
  );
  const filter = useCallback(
    (text: string, search: string) => text === WEB_ROW || matches(text, search),
    [matches],
  );
  const search = query.trim();
  const none =
    search !== "" &&
    !targets.some(({ items }) =>
      items.some(({ name, hint }) => matches(rowLabel(name, hint), search)),
    );
  return (
    <Menu.FilterProvider autoHighlight value={query} onValueChange={setQuery} filter={filter}>
      <MenuRoot
        onOpenChange={(open) => {
          if (open) chosen.current = false;
          onOpenChange(open, chosen.current);
        }}
      >
        <FormatButton label="Lien" render={<Menu.Trigger />}>
          <Link2 aria-hidden />
        </FormatButton>
        <MenuPopup className="flex w-80 flex-col" finalFocus={() => field.current}>
          <p id={headingId} className={GROUP_LABEL}>
            Vers un élément du projet
          </p>
          <div className="relative mx-1 mb-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Menu.Input
              aria-label="Chercher un élément du projet"
              aria-describedby={headingId}
              // Short enough for the field: its label, and the heading above it, say the rest.
              placeholder="Chercher un élément"
              className="h-8 w-full rounded-md border border-input bg-transparent pr-2 pl-7 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
            />
          </div>
          {/* No element holds what is typed; « Adresse web… » stays. */}
          <Status>
            {none && (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                Aucun élément ne correspond.
              </p>
            )}
          </Status>
          {/* The list scrolls, its groups its own rows (a menu holds no other); « Adresse web… »
              stays in sight at its bottom. Base UI makes it no stop of Tab, which leaves the menu:
              the arrows move among its rows, and scroll the one chosen into sight. A row of an
              element keeps a margin as high as that last row, and comes above it; that last row
              has none, in sight already, and scrolls nothing. Above it, a row keeps a margin as
              high as the label of its group: the first row of a group brings its label into sight
              (Home, or back up to the top). */}
          <Menu.List className="max-h-80 overflow-x-hidden overflow-y-auto overscroll-contain">
            {targets.map(({ kind, items }) => {
              const { icon: Icon, group } = ELEMENT_LINKS[kind];
              return (
                <Menu.Group key={kind}>
                  <Menu.GroupLabel className={GROUP_LABEL}>{group}</Menu.GroupLabel>
                  {items.map(({ name, hint }) => {
                    const href = elementHref(kind, name);
                    return (
                      <Menu.Item
                        key={href}
                        // Found by what its row says: its name, and what tells it apart.
                        label={rowLabel(name, hint)}
                        className={`${menuItem} scroll-mt-7 scroll-mb-10 pointer-coarse:scroll-mb-13`}
                        onClick={() => pick(name, href)}
                      >
                        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 truncate font-mono text-xs" title={name}>
                          {name}
                        </span>
                        {hint && (
                          // The name keeps its width; the hint takes what is left, a few letters
                          // of it at least, the rest in its tooltip.
                          <span
                            className="min-w-16 flex-1 truncate text-right text-xs text-muted-foreground"
                            title={hint}
                          >
                            {hint}
                          </span>
                        )}
                      </Menu.Item>
                    );
                  })}
                </Menu.Group>
              );
            })}
            <Menu.Group className="sticky bottom-0 mt-1 border-t bg-popover pt-1">
              <Menu.Item label={WEB_ROW} className={menuItem} onClick={() => pick("texte", WEB)}>
                <Globe aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                {WEB_ROW}
              </Menu.Item>
            </Menu.Group>
          </Menu.List>
        </MenuPopup>
      </MenuRoot>
    </Menu.FilterProvider>
  );
}
