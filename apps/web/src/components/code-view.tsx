import { Braces, Download, FoldVertical, Search, UnfoldVertical, WrapText } from "lucide-react";
import { lazy, type ReactNode, Suspense, useId, useRef, useState } from "react";

import type { EditorHandle } from "#src/components/code-view-editor";
import { CopyButton } from "#src/components/copy-button";
import { highlightJson } from "#src/components/json-preview";
import { Button } from "#src/components/ui/button";
import { sizeOf } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

// The editor comes with the first value shown, in a chunk of its own.
const Editor = lazy(() => import("#src/components/code-view-editor"));

const count = new Intl.NumberFormat("fr-FR");

/**
 * A value of the journal as real code: coloured, numbered, folded, searched (Ctrl F once focused),
 * wrapped or not; copied whole, minified or by the path under the cursor, and downloaded.
 */
export function CodeView({
  value,
  title,
  filename,
  actions,
  className,
}: {
  value: unknown;
  title: ReactNode;
  /** The name of the downloaded file, without `.json`. */
  filename: string;
  actions?: ReactNode;
  className?: string;
}) {
  const text = JSON.stringify(value, null, 2) ?? "null";
  const [wrap, setWrap] = useState(false);
  const [path, setPath] = useState("$");
  const handle = useRef<EditorHandle | null>(null);
  const titleId = useId();
  const size = new Blob([text]).size;
  const lines = text.split("\n").length;

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${filename}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className={cn("min-w-0 overflow-hidden rounded-lg border bg-card", className)}>
      <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1">
        <Braces aria-hidden className="size-3.5 text-muted-foreground" />
        <h3 id={titleId} className="mr-auto text-xs font-medium">
          {title}
        </h3>
        <span className="font-mono text-[0.68rem] text-muted-foreground">
          {count.format(lines)} ligne{lines > 1 ? "s" : ""} · {sizeOf(size)}
        </span>
        {actions}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Chercher dans la valeur"
          title="Chercher (Ctrl F dans la valeur)"
          onClick={() => handle.current?.search()}
        >
          <Search aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Tout replier"
          title="Tout replier"
          onClick={() => handle.current?.foldAll()}
        >
          <FoldVertical aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Tout déplier"
          title="Tout déplier"
          onClick={() => handle.current?.unfoldAll()}
        >
          <UnfoldVertical aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Retour à la ligne"
          aria-pressed={wrap}
          title="Retour à la ligne"
          onClick={() => setWrap(!wrap)}
          className={cn(wrap && "bg-muted text-foreground")}
        >
          <WrapText aria-hidden />
        </Button>
        <CopyButton value={text} label="Copier la valeur" />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Télécharger en JSON"
          title="Télécharger en JSON"
          onClick={download}
        >
          <Download aria-hidden />
        </Button>
      </div>
      <Suspense
        fallback={
          // The value, coloured, while the editor loads.
          <pre className="max-h-[32rem] overflow-auto p-3 font-mono text-xs leading-5">
            {highlightJson(text)}
          </pre>
        }
      >
        <Editor
          text={text}
          labelledBy={titleId}
          wrap={wrap}
          onPath={setPath}
          onReady={(editor) => (handle.current = editor)}
        />
      </Suspense>
      <div className="flex items-center gap-2 border-t px-2 py-1 text-[0.7rem] text-muted-foreground">
        <span className="min-w-0 truncate font-mono" title="Le chemin sous le curseur">
          {path}
        </span>
        <CopyButton value={path} label="Copier le chemin" className="ml-auto" />
        <CopyButton value={JSON.stringify(value) ?? "null"} label="Copier la valeur sans espaces" />
      </div>
    </section>
  );
}
