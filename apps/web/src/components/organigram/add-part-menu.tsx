import type { Imported, NewPart, OutlineNode, SchemaShape } from "@repo/element-index";
import {
  Code,
  Database,
  Globe,
  Group,
  Hourglass,
  type LucideIcon,
  Moon,
  OctagonX,
  Repeat,
  Search,
  Send,
  Shield,
  Split,
  SquareFunction,
  Type,
  Workflow,
} from "lucide-react";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";

import { CodeText } from "#src/components/code-text";
import { FormError } from "#src/components/form";
import { describe } from "#src/components/organigram/outline-words";
import { WRITE_FAILED } from "#src/components/organigram/part-settings";
import type { KnownTable } from "#src/components/organigram/part-values";
import type { AddPreview } from "#src/components/organigram/use-visual-edits";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { Select } from "#src/components/ui/select";
import { cn } from "#src/lib/utils";

// Adding a part to a workflow (P7 A of the big test, board R-ajouter): a menu under what opened
// it, the kinds of part in groups, filtered as one types, and the preview of the one highlighted:
// its row as the pile will show it, what it does, when to use it, the code it writes, and the name
// it is given. No name is asked: the part takes that of its kind, numbered when it is taken, and
// its drawer opens on it once added.

/** An event the workflow can wait for or emit: its name, and how the file imports it. */
export interface KnownEvent extends Imported {
  name: string;
  /** The fields its schema has, when the index read them. */
  fields: readonly string[];
  /** Its schema field by field, when the index reads it: what a value of each is (P15). */
  schema?: SchemaShape | undefined;
}

/**
 * A workflow of the application another one launches (V3-ajouter-etape): one that starts on an
 * event, launched by emitting it, as ADR 0019 says of « lancer sans attendre ».
 */
export interface KnownWorkflow {
  slug: string;
  /** The event it starts on. */
  event: KnownEvent;
}

/**
 * A step of a function of the project a workflow can call (V3-ajouter-etape): its function, which
 * one of the workflow's modules provides, the field it is held in, and its method.
 */
export interface KnownFunctionStep extends Imported {
  slug: string;
  method: string;
  /** The field the class holds it in when it has none typed with it yet: its slug, camelCased. */
  field: string;
}

/** A kind of part the writer adds. */
type Kind =
  | "read"
  | "insert"
  | "update"
  | "if"
  | "for"
  | "try"
  | "group"
  | "sleep"
  | "http"
  | "code"
  | "emit"
  | "wait"
  | "launch"
  | "call"
  | "fail";

/** The kinds that read or write a row of a table: the menu asks which. */
const DATABASE: ReadonlySet<Kind> = new Set(["read", "insert", "update"]);

interface Item {
  kind: Kind;
  /** Which it is in the menu: its kind, unless several items have it. */
  id?: string;
  /** The workflow it launches, for an item of « Workflows du projet ». */
  workflow?: KnownWorkflow;
  /** The step it calls, for an item of « Fonctions du projet ». */
  step?: KnownFunctionStep;
  label: string;
  icon: LucideIcon;
  does: string;
  when: string;
}

const LAUNCH_DOES =
  "Lance un autre workflow de l'application sans attendre sa fin, en émettant l'événement sur lequel il démarre : ce que l'émission envoie est son entrée. Les autres workflows qui démarrent sur cet événement partent aussi.";
const LAUNCH_WHEN = "pour confier la suite à un autre workflow : expédier une commande payée.";

/** The item of « Workflows du projet » that launches `workflow`. */
const launching = (workflow: KnownWorkflow): Item => ({
  kind: "launch",
  id: `launch:${workflow.slug}`,
  workflow,
  label: workflow.slug,
  icon: Workflow,
  does: `Lance ${workflow.slug} sans attendre sa fin, en émettant ${workflow.event.name}, l'événement sur lequel il démarre : ce que l'émission envoie est son entrée.`,
  when: LAUNCH_WHEN,
});

const CALL_DOES =
  "Appelle une étape d'une fonction du projet, une classe que des workflows partagent : elle compte pour une étape de celui-ci. La classe du workflow la reçoit dans son constructeur si elle ne l'a pas déjà ; son tiroir donne ses entrées.";
const CALL_WHEN = "pour ce que plusieurs workflows font de la même façon : envoyer une facture.";

/** The name of a function's step, as its key says it: `invoices.send`. */
const stepName = (step: KnownFunctionStep) => `${step.slug}.${step.method}`;

/** The item of « Fonctions du projet » that calls `step`. */
const calling = (step: KnownFunctionStep): Item => ({
  kind: "call",
  id: `call:${stepName(step)}`,
  step,
  label: stepName(step),
  icon: SquareFunction,
  does: `Appelle l'étape ${step.method} de la fonction ${step.slug}, une classe que des workflows partagent : elle compte pour une étape de celui-ci, sous la clé ${stepName(step)}. La classe du workflow la reçoit dans son constructeur si elle ne l'a pas déjà ; son tiroir donne ses entrées.`,
  when: CALL_WHEN,
});

/** Which an item is in the menu. */
const idOf = (item: Item) => item.id ?? item.kind;

/**
 * What the menu offers, in the groups of P7: each kind the writer adds, and after « Appels » the
 * workflows and the functions of the project, each its own item. A transaction: not yet, the
 * writer does not add one.
 */
const CATALOGUE: readonly { label: string; items: readonly Item[] }[] = [
  {
    label: "Données",
    items: [
      {
        kind: "read",
        label: "Lire une ligne",
        icon: Database,
        does: "Lit la première ligne d'une table qui remplit ses conditions. Elle est gardée sous le nom de l'étape, pour les étapes suivantes.",
        when: "pour retrouver une commande, un client, un produit.",
      },
      {
        kind: "insert",
        label: "Insérer une ligne",
        icon: Database,
        does: "Écrit une ligne dans une table ; les colonnes qu'elle ne donne pas prennent leur valeur par défaut.",
        when: "pour enregistrer une commande, un message reçu.",
      },
      {
        kind: "update",
        label: "Mettre à jour",
        icon: Database,
        does: "Change des colonnes des lignes d'une table qui remplissent ses conditions, que Postgres vérifie dans la requête.",
        when: "pour marquer une commande payée, diminuer un stock.",
      },
    ],
  },
  {
    label: "Contrôle",
    items: [
      {
        kind: "if",
        label: "Si",
        icon: Split,
        does: "Fait une chose ou une autre selon une condition : « Alors » quand elle est vraie, « Sinon » quand elle ne l'est pas.",
        when: "pour traiter à part un cas : un montant trop grand, un client absent.",
      },
      {
        kind: "for",
        label: "Pour chaque",
        icon: Repeat,
        does: "Répète ses étapes pour chaque élément d'une liste, l'un après l'autre.",
        when: "pour traiter les lignes d'une commande, ou chaque destinataire d'un message.",
      },
      {
        kind: "try",
        label: "Essayer",
        icon: Shield,
        does: "Essaie ses étapes ; si l'une échoue, le run passe à « En cas d'échec » au lieu de s'arrêter.",
        when: "pour réparer, ou prévenir quelqu'un, quand une étape peut échouer.",
      },
      {
        kind: "group",
        label: "Groupe",
        icon: Group,
        does: "Réunit des étapes sous une clé : « Défaire ce bloc » défait ensemble ce qu'elles ont fait.",
        when: "pour des étapes qui vont ensemble, et se défont ensemble.",
      },
      {
        kind: "sleep",
        label: "Dormir",
        icon: Moon,
        does: "Met le run en pause pour une durée. Le run ne coûte rien pendant la pause.",
        when: "pour laisser passer du temps : relancer un client le lendemain.",
      },
    ],
  },
  {
    label: "Appels",
    items: [
      {
        kind: "http",
        label: "Appel HTTP",
        icon: Globe,
        does: "Appelle une adresse, et réessaie si elle ne répond pas. Ce qu'elle répond est gardé dans le journal du run.",
        when: "pour parler à un autre service : un transporteur, un moyen de paiement.",
      },
      {
        kind: "code",
        label: "Étape de code",
        icon: Code,
        does: "Une étape écrite en code, réessayée si elle échoue. Ce qu'elle rend est gardé dans le journal du run.",
        when: "pour ce qu'aucun autre élément ne fait.",
      },
      {
        kind: "launch",
        label: "Lancer un workflow",
        icon: Workflow,
        does: LAUNCH_DOES,
        when: LAUNCH_WHEN,
      },
      {
        kind: "call",
        label: "Appeler une fonction",
        icon: SquareFunction,
        does: CALL_DOES,
        when: CALL_WHEN,
      },
    ],
  },
  {
    label: "Événements",
    items: [
      {
        kind: "emit",
        label: "Émettre",
        icon: Send,
        does: "Émet un événement de l'application : les workflows qui l'attendent, ou qu'il lance, le reçoivent.",
        when: "pour prévenir le reste de l'application : une commande payée, un colis parti.",
      },
      {
        kind: "wait",
        label: "Attendre un événement",
        icon: Hourglass,
        does: "Met le run en pause jusqu'à un événement, ou jusqu'au délai. Le run ne coûte rien pendant l'attente.",
        when: "pour attendre une réponse qui vient plus tard : un paiement, une livraison.",
      },
    ],
  },
  {
    label: "Fin",
    items: [
      {
        kind: "fail",
        label: "Échouer",
        icon: OctagonX,
        does: "Arrête le run en échec, avec un code et un message. Dans un Essayer, le run passe à « En cas d'échec ».",
        when: "pour refuser une entrée, ou un cas qui ne doit pas arriver.",
      },
    ],
  },
];

/**
 * The part a kind adds, before it is named: what the writer needs, each value one the drawer then
 * changes (a condition, an address, a duration), or the code (a list to go through). An event to
 * wait for or emit, a table to read or write, a workflow to launch, a function's step to call: the
 * one chosen, when there is one; why not else.
 */
function partOf(
  kind: Kind,
  event: KnownEvent | undefined,
  table: KnownTable | undefined,
  workflow: KnownWorkflow | undefined,
  step: KnownFunctionStep | undefined,
): NewPart | string {
  const imported = event ? { local: event.local, from: event.from } : NO_EVENT;
  const row = table ? { local: table.local, from: table.from } : NO_TABLE;
  switch (kind) {
    case "read":
      return typeof row === "string"
        ? row
        : { kind: "step", name: "row", does: "read", table: row };
    case "insert":
      return typeof row === "string"
        ? row
        : { kind: "step", name: "insertRow", does: "insert", table: row };
    case "update":
      return typeof row === "string"
        ? row
        : { kind: "step", name: "updateRows", does: "update", table: row };
    case "if":
      return { kind: "if", condition: "true" };
    case "for":
      return { kind: "for", item: "item", over: "[]" };
    case "try":
      return { kind: "try" };
    case "group":
      return { kind: "group", key: "group" };
    case "sleep":
      return { kind: "sleep", key: "pause", duration: "1h" };
    case "http":
      return { kind: "step", name: "callHttp", does: "http", method: "GET", url: "https://" };
    case "code":
      return { kind: "step", name: "runCode", does: "code" };
    case "emit":
      return typeof imported === "string" ? imported : { kind: "emit", event: imported };
    case "wait":
      return typeof imported === "string"
        ? imported
        : { kind: "wait", key: "waitForEvent", event: imported };
    // The event it starts on, emitted: what the emission sends is its input.
    case "launch":
      return workflow
        ? { kind: "emit", event: { local: workflow.event.local, from: workflow.event.from } }
        : NO_WORKFLOW;
    case "call":
      return step
        ? {
            kind: "call",
            function: { local: step.local, from: step.from },
            field: step.field,
            method: step.method,
          }
        : NO_FUNCTION;
    case "fail":
      return { kind: "fail", status: 500, message: "Failed" };
  }
}

/** The name a part takes, shown under its preview. */
function nameOf(part: NewPart) {
  switch (part.kind) {
    case "step":
      return part.name;
    case "sleep":
    case "wait":
    case "group":
      return part.key;
    case "for":
      return part.item;
    default:
      return undefined;
  }
}

/** Lower case, without accents: « etape » finds « Étape ». */
const folded = (text: string) =>
  text
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .toLowerCase();

const NO_EVENT = "l'application n'a pas d'événement.";
const NO_TABLE = "le projet n'a pas de table.";
const NO_WORKFLOW =
  "aucun autre workflow de l'application ne démarre sur un événement sans revenir à celui-ci.";
const NO_FUNCTION = "aucun module de ce workflow ne fournit de fonction qui ait une étape.";

/** A row of the preview, as the pile draws it: its icon, its key, its type, what it does. */
function PreviewRow({ node, added = false }: { node: OutlineNode; added?: boolean }) {
  const { icon: Icon, type, title, detail } = describe(node);
  const keyed = "key" in node;
  return (
    <div
      className={cn(
        "flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-[13px]",
        added ? "border border-dashed border-primary" : "opacity-45",
      )}
    >
      <Icon
        aria-hidden
        className={cn("size-4 flex-none", added ? "text-primary" : "text-muted-foreground")}
      />
      {keyed && <span className="flex-none font-mono font-semibold">{title}</span>}
      <span className="flex-none">{type}</span>
      {detail && (
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{detail}</span>
      )}
    </div>
  );
}

/** What the highlighted kind would add: its row among its neighbours, its words, its code. */
function Preview({
  item,
  preview,
  events,
  event,
  onEvent,
  tables,
  table,
  onTable,
  workflows,
  workflow,
  onWorkflow,
  functions,
  step,
  onStep,
}: {
  item: Item;
  preview: AddPreview;
  events: readonly KnownEvent[];
  event: KnownEvent | undefined;
  onEvent: (name: string) => void;
  tables: readonly KnownTable[];
  table: KnownTable | undefined;
  onTable: (name: string) => void;
  workflows: readonly KnownWorkflow[];
  workflow: KnownWorkflow | undefined;
  onWorkflow: (slug: string) => void;
  functions: readonly KnownFunctionStep[];
  step: KnownFunctionStep | undefined;
  onStep: (name: string) => void;
}) {
  const id = useId();
  const heading = "text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase";
  const name = "refused" in preview ? undefined : nameOf(preview.part);
  return (
    <section
      aria-label={`Aperçu : ${item.label}`}
      className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 pt-3 pb-3.5 max-sm:hidden"
    >
      <h3 className={heading}>Aperçu</h3>
      {"refused" in preview ? (
        <FormError message={preview.refused} />
      ) : (
        <>
          {preview.node && (
            <div aria-hidden className="flex flex-col rounded-lg border bg-canvas p-1">
              {preview.before && <PreviewRow node={preview.before} />}
              <PreviewRow node={preview.node} added />
              {preview.next && <PreviewRow node={preview.next} />}
            </div>
          )}
          <p className="text-[13px] leading-normal">{item.does}</p>
          <p className="text-[12.5px] leading-normal text-muted-foreground">
            <span className="text-foreground/80">Quand l'utiliser :</span> {item.when}
          </p>
          {(item.kind === "wait" || item.kind === "emit") && event && (
            <div className="flex items-center gap-2">
              <label htmlFor={`${id}-event`} className="text-xs text-muted-foreground">
                Événement
              </label>
              <Select
                id={`${id}-event`}
                value={event.name}
                onChange={(change) => onEvent(change.target.value)}
                className="h-7 w-auto font-mono text-xs"
              >
                {events.map((known) => (
                  <option key={known.name} value={known.name}>
                    {known.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {DATABASE.has(item.kind) && table && (
            <div className="flex items-center gap-2">
              <label htmlFor={`${id}-table`} className="text-xs text-muted-foreground">
                Table
              </label>
              <Select
                id={`${id}-table`}
                value={table.name}
                onChange={(change) => onTable(change.target.value)}
                className="h-7 w-auto font-mono text-xs"
              >
                {tables.map((known) => (
                  <option key={known.name} value={known.name}>
                    {known.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {item.kind === "launch" && !item.workflow && workflow && (
            <div className="flex items-center gap-2">
              <label htmlFor={`${id}-workflow`} className="text-xs text-muted-foreground">
                Workflow
              </label>
              <Select
                id={`${id}-workflow`}
                value={workflow.slug}
                onChange={(change) => onWorkflow(change.target.value)}
                className="h-7 w-auto font-mono text-xs"
              >
                {workflows.map((known) => (
                  <option key={known.slug} value={known.slug}>
                    {known.slug}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {item.kind === "call" && !item.step && step && (
            <div className="flex items-center gap-2">
              <label htmlFor={`${id}-function`} className="text-xs text-muted-foreground">
                Fonction
              </label>
              <Select
                id={`${id}-function`}
                value={stepName(step)}
                onChange={(change) => onStep(change.target.value)}
                className="h-7 w-auto font-mono text-xs"
              >
                {functions.map((known) => (
                  <option key={stepName(known)} value={stepName(known)}>
                    {stepName(known)}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <h3 className={heading}>Le code qu'il écrit</h3>
          <CodeText code={preview.code} className="text-xs" />
          {name !== undefined && (
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <Type aria-hidden className="size-3.5" />
              Nom donné <span className="font-mono text-foreground">{name}</span>
              <span>· à changer dans son tiroir, ou d'un double-clic sur sa ligne</span>
            </p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The menu that adds a part where its opener says: after a part, first in a block, at the end. The
 * field filters the kinds by their name or what they do; ↑ ↓ move, Entrée adds, Échap closes. A
 * kind that cannot go there is left out, and the foot of the menu says why. Each opening starts
 * afresh.
 */
export function AddPartMenu({
  open,
  onOpenChange,
  anchor,
  where,
  events,
  tables,
  workflows,
  functions,
  waiting = false,
  preview,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What opened it: the menu shows under it, and gives it the focus back. */
  anchor: HTMLElement | undefined;
  /** Where it adds, in words: « après label », « dans Toujours de shipping ». */
  where: string;
  events: readonly KnownEvent[];
  /** The tables of the project a step can read or write. */
  tables: readonly KnownTable[];
  /** The workflows of the application this one can launch, each an item of its own. */
  workflows: readonly KnownWorkflow[];
  /** The steps of the functions this one can call, each an item of its own. */
  functions: readonly KnownFunctionStep[];
  /** Another edit is on its way: the part is added once it has landed. */
  waiting?: boolean;
  /** What a part would write here, in the code as last read. */
  preview: (part: NewPart) => AddPreview;
  /** Adds the part; why it could not be, said in the menu. */
  onAdd: (part: NewPart) => Promise<string | undefined>;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string>();
  const [eventName, setEventName] = useState<string>();
  const [tableName, setTableName] = useState<string>();
  const [workflowSlug, setWorkflowSlug] = useState<string>();
  const [stepChosen, setStepChosen] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setActive(undefined);
      setEventName(undefined);
      setTableName(undefined);
      setWorkflowSlug(undefined);
      setStepChosen(undefined);
      setError(undefined);
    }
  }
  const event = events.find((known) => known.name === eventName) ?? events[0];
  const table = tables.find((known) => known.name === tableName) ?? tables[0];
  const workflow = workflows.find((known) => known.slug === workflowSlug) ?? workflows[0];
  const step = functions.find((known) => stepName(known) === stepChosen) ?? functions[0];
  // After « Appels », the workflows and the functions of the project, each one click
  // (V3-ajouter-etape).
  const catalogue = useMemo(
    () =>
      CATALOGUE.flatMap((group) =>
        group.label === "Appels"
          ? [
              group,
              ...(workflows.length > 0
                ? [{ label: "Workflows du projet", items: workflows.map(launching) }]
                : []),
              ...(functions.length > 0
                ? [{ label: "Fonctions du projet", items: functions.map(calling) }]
                : []),
            ]
          : [group],
      ),
    [workflows, functions],
  );

  // What each item would write here: once per reading of the code, and per event, table,
  // workflow or function chosen.
  const previews = useMemo(() => {
    const all = new Map<string, AddPreview>();
    for (const group of catalogue) {
      for (const item of group.items) {
        const part = partOf(item.kind, event, table, item.workflow ?? workflow, item.step ?? step);
        all.set(idOf(item), typeof part === "string" ? { refused: part } : preview(part));
      }
    }
    return all;
  }, [catalogue, preview, event, table, workflow, step]);

  // The items that go here, those the field finds; the others, and why they do not.
  const words = folded(query.trim());
  const groups = catalogue
    .map((group) => ({
      label: group.label,
      items: group.items.filter((item) => {
        const found = previews.get(idOf(item));
        return (
          found !== undefined &&
          !("refused" in found) &&
          (words === "" || folded(`${item.label} ${item.does}`).includes(words))
        );
      }),
    }))
    .filter((group) => group.items.length > 0);
  const shown = groups.flatMap((group) => group.items);
  const left = new Map<string, string[]>();
  for (const group of catalogue) {
    for (const item of group.items) {
      const found = previews.get(idOf(item));
      if (found && "refused" in found) {
        left.set(found.refused, [...(left.get(found.refused) ?? []), item.label]);
      }
    }
  }
  const current = shown.find((item) => idOf(item) === active) ?? shown[0];
  const currentPreview = current && previews.get(idOf(current));
  const optionId = (item: Item) => `${id}-${idOf(item)}`;

  const add = async (item: Item | undefined) => {
    const found = item && previews.get(idOf(item));
    if (!found || "refused" in found || busy || waiting) return;
    setBusy(true);
    setError(undefined);
    try {
      const why = await onAdd(found.part);
      if (why) setError(why);
      else onOpenChange(false);
    } catch (failure) {
      console.error(failure);
      setError(WRITE_FAILED);
    } finally {
      setBusy(false);
    }
  };

  const move = (by: number) => {
    if (shown.length === 0) return;
    const index = current ? shown.indexOf(current) : -1;
    const next = shown[(index + by + shown.length) % shown.length];
    if (next) {
      setActive(idOf(next));
      document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
    }
  };
  const onKeyDown = (keyed: KeyboardEvent<HTMLInputElement>) => {
    switch (keyed.key) {
      case "ArrowDown":
        move(1);
        break;
      case "ArrowUp":
        move(-1);
        break;
      case "Enter":
        void add(current);
        break;
      default:
        return;
    }
    keyed.preventDefault();
  };

  return (
    <PopoverRoot
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <PopoverPopup
        anchor={anchor}
        label={`Ajouter ${where}`}
        initialFocus={field}
        // Back to what opened it, while it is still in the page.
        finalFocus={() => (anchor?.isConnected ? anchor : true)}
        className="flex w-[min(42.5rem,calc(100vw-1rem))] flex-col p-0"
      >
        <div className="border-b p-2">
          <label className="flex h-8 items-center gap-2 rounded-lg border border-input px-2.5 text-muted-foreground focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/14 pointer-coarse:h-11">
            <Search aria-hidden className="size-3.5 flex-none" />
            <input
              ref={field}
              role="combobox"
              aria-label="Filtrer les éléments"
              aria-expanded
              aria-controls={`${id}-list`}
              aria-activedescendant={current ? optionId(current) : undefined}
              aria-autocomplete="list"
              value={query}
              placeholder="Filtrer : un nom, ou ce qu'il fait"
              onChange={(change) => {
                setQuery(change.target.value);
                setActive(undefined);
                setError(undefined);
              }}
              onKeyDown={onKeyDown}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            <span className="flex-none text-[11px] whitespace-nowrap">{where}</span>
          </label>
        </div>
        <div className="flex max-h-[min(26rem,60vh)] min-h-0">
          <div
            id={`${id}-list`}
            role="listbox"
            aria-label="Éléments"
            className="flex w-60 flex-none flex-col overflow-y-auto border-r px-1.5 pt-0.5 pb-2 max-sm:w-full max-sm:border-r-0"
          >
            {shown.length === 0 && (
              <p className="px-2.5 py-3 text-xs text-muted-foreground">
                Aucun élément ne répond à « {query.trim()} ».
              </p>
            )}
            {groups.map((group, place) => (
              <div
                key={group.label}
                role="group"
                // By its place: a label with spaces would be several ids.
                aria-labelledby={`${id}-group-${place}`}
                className="flex flex-col gap-px"
              >
                <div
                  id={`${id}-group-${place}`}
                  className="h-6 px-2.5 pt-1.5 text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase"
                >
                  {group.label}
                </div>
                {group.items.map((item) => {
                  const chosen = item === current;
                  return (
                    // A press on an option adds it; the field keeps the focus, and the keys.
                    <div
                      key={idOf(item)}
                      id={optionId(item)}
                      role="option"
                      aria-selected={chosen}
                      aria-disabled={busy || waiting || undefined}
                      onPointerMove={() => setActive(idOf(item))}
                      onMouseDown={(press) => press.preventDefault()}
                      onClick={() => void add(item)}
                      className={cn(
                        "flex h-7 cursor-default items-center gap-2 rounded-md px-2.5 text-[13px] whitespace-nowrap pointer-coarse:min-h-11",
                        chosen ? "bg-accent text-foreground" : "text-foreground/80",
                      )}
                    >
                      <item.icon
                        aria-hidden
                        className={cn(
                          "size-[15px] flex-none",
                          chosen ? "text-primary" : "text-muted-foreground",
                        )}
                      />
                      <span>{item.label}</span>
                      {chosen && (
                        // The hint repeats the keys of the footer: it is not part of the name.
                        <span aria-hidden className="ml-auto text-[11px] text-muted-foreground">
                          Entrée
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {current && currentPreview && (
            <Preview
              item={current}
              preview={currentPreview}
              events={events}
              event={event}
              onEvent={setEventName}
              tables={tables}
              table={table}
              onTable={setTableName}
              workflows={workflows}
              workflow={workflow}
              onWorkflow={setWorkflowSlug}
              functions={functions}
              step={step}
              onStep={setStepChosen}
            />
          )}
        </div>
        <div className="flex flex-col gap-1.5 border-t px-3 py-2 text-[11.5px] text-muted-foreground">
          {error && <FormError message={error} />}
          {waiting && (
            <p role="status">Une modification s'écrit : l'ajout attend qu'elle finisse.</p>
          )}
          <div className="flex items-start gap-3">
            <p className="flex-1">
              {[...left].map(([why, labels]) => (
                <span key={why} className="block">
                  Pas ici : {labels.join(", ")}. {why.charAt(0).toUpperCase()}
                  {why.slice(1)}
                </span>
              ))}
            </p>
            <span className="whitespace-nowrap max-sm:hidden">
              ↑ ↓ choisir · Entrée ajouter · Échap fermer
            </span>
          </div>
        </div>
      </PopoverPopup>
    </PopoverRoot>
  );
}
