import type { OutlineNode } from "@repo/element-index";
import { Code, X } from "lucide-react";
import { useEffect } from "react";

import { describe, lines } from "#src/components/organigram/outline-words";
import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import { cn } from "#src/lib/utils";

/** A line of the drawer: what, then its value. */
function Row({
  term,
  children,
  mono = false,
}: {
  term: string;
  children: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs font-medium text-muted-foreground">{term}</dt>
      <dd className={mono ? "font-mono text-sm break-all" : "text-sm"}>{children}</dd>
    </div>
  );
}

/**
 * The drawer of a part of the organigramme or the pile, read only: what the code says of it, and
 * the way to its line in the Code view. Échap closes it.
 */
export function StepDrawer({
  node,
  onClose,
  onShowCode,
}: {
  node: OutlineNode;
  onClose: () => void;
  onShowCode: (line: number) => void;
}) {
  const { icon: Icon, type, title, detail } = describe(node);
  // A step written as a method is read in its method, not where run calls it (ADR 0023).
  const place = node.kind === "step" && node.method ? node.method : node.at;
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return (
    <aside
      aria-label={`${title} · ${type}`}
      className="absolute inset-y-0 right-0 z-10 flex w-[25rem] max-w-full flex-col border-l bg-popover shadow-lg"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <span className="flex size-6 items-center justify-center rounded-md border bg-muted">
          <Icon aria-hidden className="size-3.5" />
        </span>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          <span className={cn((node.kind !== "if" || detail) && "font-mono")}>{title}</span>{" "}
          <span className="font-medium text-muted-foreground">· {type}</span>
        </h2>
        <IconButton label="Fermer" title="Fermer (Échap)" onClick={onClose}>
          <X aria-hidden />
        </IconButton>
      </div>
      <dl className="flex flex-col gap-4 overflow-auto p-4">
        {"fullKey" in node && (
          <Row term="Clé dans le journal" mono>
            {node.fullKey}
          </Row>
        )}
        {detail && node.kind !== "if" && (
          <Row
            term={node.kind === "step" && node.does === "function" ? "Fonction appelée" : "Détail"}
            mono
          >
            {detail}
          </Row>
        )}
        {node.kind === "step" && node.attempts !== undefined && (
          <Row term="Essais">{node.attempts}</Row>
        )}
        {node.kind === "step" && node.emits && node.emits.length > 0 && (
          <Row term="Émet" mono>
            {node.emits.join(", ")}
          </Row>
        )}
        {node.kind === "if" && (
          <Row term="Condition" mono>
            {node.condition}
          </Row>
        )}
        {node.kind === "for" && (
          <Row term="Pour chaque élément de" mono>
            {node.over}
          </Row>
        )}
        <Row term={place === node.at ? "Dans le code" : "Sa méthode"}>{lines(place)}</Row>
        <p className="text-xs text-muted-foreground">
          Lecture seule : l'organigramme et la pile ne modifient pas encore le workflow.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => onShowCode(place.line)}
        >
          <Code aria-hidden /> Voir dans le code
        </Button>
      </dl>
    </aside>
  );
}
