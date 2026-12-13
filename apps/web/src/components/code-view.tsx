import { Menu } from "@base-ui/react/menu";
import {
  Braces,
  Download,
  Ellipsis,
  FoldVertical,
  Minimize2,
  Search,
  UnfoldVertical,
  WrapText,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import type { EditorHandle } from "#src/components/code-view-editor";
import { CopyButton } from "#src/components/copy-button";
import { highlightJson } from "#src/components/json-preview";
import { IconButton } from "#src/components/ui/icon-button";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { copyAndAnnounce } from "#src/lib/clipboard";
import { countOf, sizeOf } from "#src/lib/format";
import { usePhone } from "#src/lib/media";
import { cn } from "#src/lib/utils";

// The editor comes with the first value shown, in a chunk of its own.
const Editor = lazy(() => import("#src/components/code-view-editor"));

const item = cn(menuItem, "[&_svg]:size-4 [&_svg]:text-muted-foreground");

/**
 * The value, coloured, while the editor loads: set as the editor sets it (its size, its line
 * height, its padding, the width of its two gutters), so that the editor takes its place without
 * a jump. The gutters are a padding: the line numbers, at least 20 px, then the fold markers.
 */
export function CodeFallback({
  text,
  lines,
  wrap,
}: {
  text: string;
  lines: number;
  wrap: boolean;
}) {
  return (
    <pre
      style={{ "--digits": String(lines).length } as CSSProperties}
      className={cn(
        "max-h-(--code-max-h) overflow-auto py-[4px] pr-[2px] pl-[calc(max(20px,var(--digits)*1ch+8px)+1rem+6px)] font-mono text-(length:--code-size) leading-(--code-leading) pointer-coarse:pl-[calc(max(20px,var(--digits)*1ch+8px)+1.5rem+6px)]",
        wrap && "wrap-anywhere whitespace-pre-wrap",
      )}
    >
      {highlightJson(text)}
    </pre>
  );
}

/**
 * A value of the journal as real code: coloured, numbered, folded, searched (Ctrl F once focused),
 * wrapped or not; copied whole, minified or by the path under the cursor, and downloaded. In a
 * narrow block (a phone, a column), only the copy stays in sight: the rest is in its menu.
 */
export function CodeView({
  value,
  title,
  filename,
  className,
}: {
  value: unknown;
  title: ReactNode;
  /** The name of the downloaded file, without `.json`. */
  filename: string;
  /** Inside another panel: its border and its corners. */
  className?: string;
}) {
  // Once per value, not per render: a large value is long to write out, and a slow render would
  // keep the page from answering (the query keeps the identity of data that did not change).
  const { text, size, lines, minified } = useMemo(() => {
    const written = JSON.stringify(value, null, 2) ?? "null";
    return {
      text: written,
      size: new Blob([written]).size,
      lines: written.split("\n").length,
      minified: JSON.stringify(value) ?? "null",
    };
  }, [value]);
  const phone = usePhone();
  // A phone wraps long lines from the start: a scroller sideways in every block is a chore.
  const [wrap, setWrap] = useState(phone);
  const [path, setPath] = useState("$");
  // Whether the buttons of the toolbar are hidden (a narrow block) as the menu opens: it then
  // holds them too.
  const [compact, setCompact] = useState(false);
  const handle = useRef<EditorHandle | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${filename}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      className={cn(
        // `--code-max-h`: the editor and what stands for it while it loads stop at the same
        // height, never taller than most of a screen.
        "@container min-w-0 overflow-hidden rounded-lg border bg-card [--code-max-h:min(32rem,60svh)] [--code-surface:var(--card)] has-[.cm-focused]:border-ring has-[.cm-focused]:ring-3 has-[.cm-focused]:ring-ring/50",
        className,
      )}
    >
      <div className="flex items-center gap-2 border-b py-1 pr-1.5 pl-3">
        <Braces aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-col @xl:flex-row @xl:items-baseline @xl:gap-2">
          {/* Cut on the narrowest phones (320 px): whole in its tooltip. */}
          <h3
            id={titleId}
            title={typeof title === "string" ? title : undefined}
            className="truncate text-xs font-medium"
          >
            {title}
          </h3>
          <span className="truncate font-mono text-[0.7rem] text-muted-foreground">
            {countOf(lines, "ligne")} · {sizeOf(size)}
          </span>
        </div>
        <div ref={toolbar} className="hidden shrink-0 items-center gap-0.5 @xl:flex">
          <IconButton
            label="Chercher dans la valeur"
            title="Chercher (Ctrl F dans la valeur)"
            onClick={() => handle.current?.search()}
          >
            <Search aria-hidden />
          </IconButton>
          <IconButton label="Tout replier" onClick={() => handle.current?.foldAll()}>
            <FoldVertical aria-hidden />
          </IconButton>
          <IconButton label="Tout déplier" onClick={() => handle.current?.unfoldAll()}>
            <UnfoldVertical aria-hidden />
          </IconButton>
          <IconButton
            label="Retour à la ligne"
            aria-pressed={wrap}
            onClick={() => setWrap(!wrap)}
            className={cn(wrap && "bg-muted text-foreground")}
          >
            <WrapText aria-hidden />
          </IconButton>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <CopyButton value={text} label="Copier la valeur" />
          <MenuRoot
            onOpenChange={(open) => {
              if (open) {
                setCompact(!(toolbar.current?.checkVisibility() ?? false));
              }
            }}
          >
            <Menu.Trigger
              render={<IconButton label="Plus d'actions sur la valeur" title="Plus d'actions" />}
            >
              <Ellipsis aria-hidden />
            </Menu.Trigger>
            <MenuPopup align="end" sideOffset={4} className="min-w-56">
              {compact && (
                <>
                  <Menu.Item className={item} onClick={() => handle.current?.search()}>
                    <Search aria-hidden /> Chercher
                  </Menu.Item>
                  <Menu.Item className={item} onClick={() => handle.current?.foldAll()}>
                    <FoldVertical aria-hidden /> Tout replier
                  </Menu.Item>
                  <Menu.Item className={item} onClick={() => handle.current?.unfoldAll()}>
                    <UnfoldVertical aria-hidden /> Tout déplier
                  </Menu.Item>
                  <Menu.CheckboxItem className={item} checked={wrap} onCheckedChange={setWrap}>
                    <WrapText aria-hidden /> Retour à la ligne
                  </Menu.CheckboxItem>
                  <Menu.Separator className="-mx-1 my-1 h-px bg-border" />
                </>
              )}
              <Menu.Item className={item} onClick={download}>
                <Download aria-hidden /> Télécharger en JSON
              </Menu.Item>
              <Menu.Item
                className={item}
                onClick={() => void copyAndAnnounce(minified, "Valeur copiée sans espaces")}
              >
                <Minimize2 aria-hidden /> Copier sans espaces
              </Menu.Item>
            </MenuPopup>
          </MenuRoot>
        </div>
      </div>
      <Suspense fallback={<CodeFallback text={text} lines={lines} wrap={wrap} />}>
        <Editor
          text={text}
          labelledBy={titleId}
          wrap={wrap}
          onPath={setPath}
          onReady={(editor) => (handle.current = editor)}
        />
      </Suspense>
      {/* The path under the caret, once the reader has placed it: « $ » alone says nothing. */}
      {path !== "$" && (
        <div className="flex items-center gap-2 border-t py-0.5 pr-1.5 pl-3 text-[0.7rem] text-muted-foreground">
          <span className="min-w-0 truncate font-mono" title="Le chemin sous le curseur">
            {path}
          </span>
          <CopyButton value={path} label="Copier le chemin" className="ml-auto" />
        </div>
      )}
    </section>
  );
}
