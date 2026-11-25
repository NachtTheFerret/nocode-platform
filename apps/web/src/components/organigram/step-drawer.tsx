import type { OutlineNode, PartPlace } from "@repo/element-index";
import { Code, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";

import { describe, lines, nodeId } from "#src/components/organigram/outline-words";
import { type MakeEdit, PartSettings } from "#src/components/organigram/part-settings";
import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import { cn } from "#src/lib/utils";

/** The parts whose settings the drawer writes. */
const SETTINGS = new Set<OutlineNode["kind"]>([
  "step",
  "sleep",
  "wait",
  "fail",
  "rollback",
  "group",
]);

/** Where a new part can go in a block: first in each of its parts. */
function placesIn(node: OutlineNode): { label: string; place: PartPlace }[] {
  const at = node.at.from;
  switch (node.kind) {
    case "group":
      return [{ label: "Dans le groupe", place: { first: at } }];
    case "for":
      return [{ label: "Dans la boucle", place: { first: at } }];
    case "try":
      return [
        { label: "Dans Essayer", place: { first: at, branch: "try" } },
        { label: "Dans En cas d'échec", place: { first: at, branch: "catch" } },
        { label: "Dans Toujours", place: { first: at, branch: "finally" } },
      ];
    case "if":
      return [
        { label: "Dans Alors", place: { first: at, branch: "then" } },
        { label: "Dans Sinon", place: { first: at, branch: "else" } },
      ];
    default:
      return [];
  }
}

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
 * The drawer of a part of the organigramme or the pile: its settings, which it writes in the code
 * (ADR 0019), what the code says of it, and the way to its line in the Code view. Échap closes it.
 */
export function StepDrawer({
  node,
  onClose,
  onShowCode,
  onEdit,
  onAdd,
  readOnly,
}: {
  node: OutlineNode;
  onClose: () => void;
  onShowCode: (line: number) => void;
  /** Writes an edit in the code; none: the drawer only reads. */
  onEdit?: MakeEdit | undefined;
  /** Opens the dialog that adds a part there, said in words. */
  onAdd?: ((place: PartPlace, where: string) => void) | undefined;
  /** Why the file is read only here: a protected branch, a generated file. */
  readOnly?: string | undefined;
}) {
  const { icon: Icon, type, title, detail } = describe(node);
  // Why the part could not be removed, until another is chosen.
  const [removal, setRemoval] = useState<string>();
  const [shownFor, setShownFor] = useState(nodeId(node));
  if (nodeId(node) !== shownFor) {
    setShownFor(nodeId(node));
    setRemoval(undefined);
  }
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
      <div className="flex flex-col gap-5 overflow-auto p-4">
        {onEdit && SETTINGS.has(node.kind) && (
          <section aria-label="Réglages" className="flex flex-col gap-4">
            {readOnly !== undefined && (
              <p className="text-xs text-muted-foreground">Lecture seule : {readOnly}.</p>
            )}
            <PartSettings node={node} disabled={readOnly !== undefined} onEdit={onEdit} />
          </section>
        )}
        <dl className="flex flex-col gap-4">
          {"fullKey" in node && (
            <Row term="Clé dans le journal" mono>
              {node.fullKey}
            </Row>
          )}
          {detail && node.kind !== "if" && (
            <Row
              term={
                node.kind === "step" && node.does === "function" ? "Fonction appelée" : "Détail"
              }
              mono
            >
              {detail}
            </Row>
          )}
          {!onEdit && node.kind === "step" && node.attempts !== undefined && (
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
        </dl>
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => onShowCode(place.line)}
        >
          <Code aria-hidden /> Voir dans le code
        </Button>
        {onEdit && onAdd && readOnly === undefined && (
          <section aria-label="Ajouter et supprimer" className="flex flex-col gap-2 border-t pt-4">
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => onAdd({ after: node.at.from }, `Après ${title}.`)}
              >
                <Plus aria-hidden /> Ajouter après
              </Button>
              {placesIn(node).map((inside) => (
                <Button
                  key={inside.label}
                  variant="outline"
                  size="sm"
                  onClick={() => onAdd(inside.place, `${inside.label} de ${title}.`)}
                >
                  <Plus aria-hidden /> {inside.label}
                </Button>
              ))}
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="self-start text-destructive hover:text-destructive"
              onClick={() =>
                void onEdit({ kind: "remove", at: node.at.from }).then((why) => {
                  setRemoval(why);
                  if (why === undefined) onClose();
                })
              }
            >
              <Trash2 aria-hidden /> Supprimer
            </Button>
            {removal && (
              <p role="alert" className="text-xs text-destructive">
                {removal}
              </p>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
