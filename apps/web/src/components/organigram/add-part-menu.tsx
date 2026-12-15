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
  Plus,
  Repeat,
  Search,
  Send,
  Shield,
  Split,
  SquareFunction,
  Type,
  Workflow,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation, Trans } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { CodeText } from "#src/components/code-text";
import { FormError } from "#src/components/form";
import { NewEventDialog } from "#src/components/new-event-dialog";
import { NewFunctionDialog } from "#src/components/new-function-dialog";
import { NewTableDialog } from "#src/components/new-table-dialog";
import { describe } from "#src/components/organigram/outline-words";
import { writeFailed } from "#src/components/organigram/part-settings";
import type { KnownTable } from "#src/components/organigram/part-values";
import type { AddPreview } from "#src/components/organigram/use-visual-edits";
import { Button } from "#src/components/ui/button";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { Select } from "#src/components/ui/select";
import { i18n } from "#src/i18n/i18n";
import { fileName } from "#src/lib/files";
import { cn } from "#src/lib/utils";

// Adding a part to a workflow (P7 A of the big test, board R-ajouter): a menu under what opened
// it, the kinds of part in groups, filtered as one types, and the preview of the one highlighted:
// its row as the pile will show it, what it does, when to use it, the code it writes, and the name
// it is given. No name is asked: the part takes that of its kind, numbered when it is taken, and
// its drawer opens on it once added. A table, an event or a function the project lacks is created
// from the menu, and the part added on it (owner's ask, 2026-12-09).

/** An event the workflow can wait for or emit: its name, and how the file imports it. */
export interface KnownEvent extends Imported {
  name: string;
  /** The fields its schema has, when the index read them. */
  fields: readonly string[];
  /** Its schema field by field, when the index reads it: what a value of each is (P15). */
  schema?: SchemaShape | undefined;
  /** The file that declares it: what the menu creates is found by it. */
  path?: string;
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
  /** The file of its function: what the menu creates is found by it. */
  path?: string;
}

/** A kind of part the writer adds. */
type Kind =
  | "read"
  | "list"
  | "count"
  | "sum"
  | "insert"
  | "update"
  | "delete"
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
const DATABASE: ReadonlySet<Kind> = new Set([
  "read",
  "list",
  "count",
  "sum",
  "insert",
  "update",
  "delete",
]);

/** A group of the menu. */
type Section = "data" | "control" | "calls" | "events" | "end";

interface Item {
  kind: Kind;
  /** Which it is in the menu: its kind, unless several items have it. */
  id?: string;
  /** The workflow it launches, for an item of « Workflows du projet ». */
  workflow?: KnownWorkflow;
  /** The step it calls, for an item of « Fonctions du projet ». */
  step?: KnownFunctionStep;
  /** The event it sends or waits for, for an item found by the event's name. */
  event?: KnownEvent;
  /** The table it reads or writes, for an item found by the table's name. */
  table?: KnownTable;
  label: string;
  icon: LucideIcon;
  does: string;
  when: string;
}

/** The item of « Workflows du projet » that launches `workflow`. */
const launching = (workflow: KnownWorkflow): Item => ({
  kind: "launch",
  id: `launch:${workflow.slug}`,
  workflow,
  label: workflow.slug,
  icon: Workflow,
  does: i18n.t("parts:add.launches", { workflow: workflow.slug, event: workflow.event.name }),
  when: i18n.t("parts:add.kinds.launch.when"),
});

/** The name of a function's step, as its key says it: `invoices.send`. */
const stepName = (step: KnownFunctionStep) => `${step.slug}.${step.method}`;

/** The item of « Fonctions du projet » that calls `step`. */
const calling = (step: KnownFunctionStep): Item => ({
  kind: "call",
  id: `call:${stepName(step)}`,
  step,
  label: stepName(step),
  icon: SquareFunction,
  does: i18n.t("parts:add.calls", {
    method: step.method,
    function: step.slug,
    key: stepName(step),
  }),
  when: i18n.t("parts:add.kinds.call.when"),
});

/** Which an item is in the menu. */
const idOf = (item: Item) => item.id ?? item.kind;

/**
 * The name of an item found by the name of its event or its table: the field finds an event or a
 * table by its name, not only by what is done with it (« heures » finds « Émettre heures.saisies »,
 * test of 2026-12-13, J25).
 */
const NAMED = [
  "emit",
  "wait",
  "read",
  "list",
  "count",
  "sum",
  "insert",
  "update",
  "delete",
] as const;

const namedOf = (kind: Kind) => {
  const known = NAMED.find((one) => one === kind);
  return known && ((name: string) => i18n.t(`parts:add.named.${known}`, { name }));
};

/**
 * What the menu offers, in the groups of P7: each kind the writer adds, and after « Appels » the
 * workflows and the functions of the project, each its own item. A transaction: not yet, the
 * writer does not add one.
 */
const CATALOGUE: readonly { id: Section; kinds: readonly Kind[] }[] = [
  { id: "data", kinds: ["read", "list", "count", "sum", "insert", "update", "delete"] },
  { id: "control", kinds: ["if", "for", "try", "group", "sleep"] },
  { id: "calls", kinds: ["http", "code", "launch", "call"] },
  { id: "events", kinds: ["emit", "wait"] },
  { id: "end", kinds: ["fail"] },
];

const ICONS: Record<Kind, LucideIcon> = {
  read: Database,
  list: Database,
  count: Database,
  sum: Database,
  insert: Database,
  update: Database,
  delete: Database,
  if: Split,
  for: Repeat,
  try: Shield,
  group: Group,
  sleep: Moon,
  http: Globe,
  code: Code,
  launch: Workflow,
  call: SquareFunction,
  emit: Send,
  wait: Hourglass,
  fail: OctagonX,
};

/** The item of a kind, in the language shown. */
const itemOf = (kind: Kind): Item => ({
  kind,
  icon: ICONS[kind],
  label: i18n.t(`parts:add.kinds.${kind}.label`),
  does: i18n.t(`parts:add.kinds.${kind}.does`),
  when: i18n.t(`parts:add.kinds.${kind}.when`),
});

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
  const imported = event ? { local: event.local, from: event.from } : i18n.t("parts:add.no.event");
  const row = table ? { local: table.local, from: table.from } : i18n.t("parts:add.no.table");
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
    case "list":
      return typeof row === "string"
        ? row
        : { kind: "step", name: "rows", does: "list", table: row };
    case "count":
      return typeof row === "string"
        ? row
        : { kind: "step", name: "rowCount", does: "count", table: row };
    // Its first column of numbers; a table with none has nothing to add up.
    case "sum": {
      if (typeof row === "string") return row;
      const column = table?.numbers?.[0];
      return column === undefined
        ? i18n.t("parts:add.noNumbers", { table: table?.name ?? "" })
        : { kind: "step", name: "total", does: "sum", table: row, column };
    }
    // Its first condition, on the key of the table as the generator names it, holds no row.
    case "delete":
      return typeof row === "string"
        ? row
        : {
            kind: "step",
            name: "deleteRows",
            does: "delete",
            table: row,
            key: table?.columns.includes("id") ? "id" : (table?.columns[0] ?? "id"),
          };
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
        : i18n.t("parts:add.no.workflow");
    case "call":
      return step
        ? {
            kind: "call",
            function: { local: step.local, from: step.from },
            field: step.field,
            method: step.method,
          }
        : i18n.t("parts:add.no.function");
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

/** What a kind needs that the project may lack, and the menu then creates. */
type Need = "table" | "event" | "function";

const needOf = (kind: Kind): Need | undefined =>
  DATABASE.has(kind)
    ? "table"
    : kind === "emit" || kind === "wait"
      ? "event"
      : kind === "call"
        ? "function"
        : undefined;

/** Where what the menu creates is saved, and what is drafted already. */
export interface CreateHere {
  projectId: string;
  branch: string;
  /** The folder of the workflow, without its `workflows/`: an event goes in its `events/`. */
  folder: string;
  drafts: Drafts;
}

/**
 * Stand-ins for what is not created yet, to know whether a kind goes here once it is: what the
 * writer refuses there (a step in a method, …) it would refuse whatever the table or the event.
 */
const SOME_EVENT: KnownEvent = { name: "", local: "newEvent", from: "#src/new.event", fields: [] };
// With a column of numbers: what a total needs of the table to come.
const SOME_TABLE: KnownTable = {
  name: "",
  local: "newTable",
  from: "@repo/db",
  columns: [],
  numbers: ["amount"],
};

/**
 * The table an item takes: the one chosen, or for a total the first that has a column of numbers
 * when the one chosen has none, so that a total stays in the menu. The choice stays for the others.
 */
const tableFor = (kind: Kind, tables: readonly KnownTable[], chosen: KnownTable | undefined) =>
  kind === "sum" && !chosen?.numbers?.length
    ? (tables.find((known) => known.numbers?.length) ?? chosen)
    : chosen;
const SOME_STEP: KnownFunctionStep = {
  slug: "new-function",
  method: "run",
  local: "NewFunction",
  from: "#src/new.function",
  field: "newFunction",
};

/** What an item offers here: the part it adds, or what to create first; refused, why not. */
type Offer = AddPreview | { needs: Need };

/** How long a creation waits to be read by the index before the menu says so. */
const CREATED_READ_MS = 15_000;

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

/** A select of the preview: what the part takes, and the button that creates another. */
function Choice({
  id,
  label,
  value,
  options,
  onChange,
  create,
}: {
  id: string;
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  /** The button that creates another, beside it. */
  create: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <Select
        id={id}
        value={value}
        onChange={(change) => onChange(change.target.value)}
        className="h-7 w-auto font-mono text-xs"
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </Select>
      {create}
    </div>
  );
}

/**
 * What the highlighted kind would add: its row among its neighbours, its words, its code. A kind
 * whose table, event or function the project lacks says so instead, and offers to create one.
 */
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
  onCreate,
}: {
  item: Item;
  preview: Offer;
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
  /** Creates what a kind needs, then adds the part on it; undefined where nothing is created. */
  onCreate: ((need: Need) => void) | undefined;
}) {
  const { t } = useTranslation(["parts", "common"]);
  const id = useId();
  const heading = "text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase";
  const name = "part" in preview ? nameOf(preview.part) : undefined;
  // Beside the select of a table, an event or a function: another, made here and taken.
  const another = (need: Need) =>
    onCreate && (
      <Button type="button" variant="ghost" size="xs" onClick={() => onCreate(need)}>
        <Plus aria-hidden />
        {t(`add.create.${need}`)}
      </Button>
    );
  return (
    <section
      aria-label={t("add.previewOf", { part: item.label })}
      className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 pt-3 pb-3.5 max-sm:hidden"
    >
      <h3 className={heading}>{t("add.preview")}</h3>
      {"refused" in preview ? (
        <FormError message={preview.refused} />
      ) : (
        <>
          {"node" in preview && preview.node && (
            <div aria-hidden className="flex flex-col rounded-lg border bg-canvas p-1">
              {preview.before && <PreviewRow node={preview.before} />}
              <PreviewRow node={preview.node} added />
              {preview.next && <PreviewRow node={preview.next} />}
            </div>
          )}
          <p className="text-[13px] leading-normal">{item.does}</p>
          <p className="text-[12.5px] leading-normal text-muted-foreground">
            <span className="text-foreground/80">{t("add.whenToUse")}</span> {item.when}
          </p>
          {"needs" in preview ? (
            <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-3">
              <p className="text-[12.5px] leading-normal">{t(`add.missing.${preview.needs}`)}</p>
              {onCreate && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onCreate(preview.needs)}
                >
                  <Plus aria-hidden />
                  {t(`add.create.${preview.needs}`)}
                </Button>
              )}
              <p className="text-xs text-muted-foreground">{t("add.draft")}</p>
            </div>
          ) : (
            <>
              {(item.kind === "wait" || item.kind === "emit") && !item.event && event && (
                <Choice
                  id={`${id}-event`}
                  label={t("choice.event")}
                  value={event.name}
                  options={events.map((known) => known.name)}
                  onChange={onEvent}
                  create={another("event")}
                />
              )}
              {DATABASE.has(item.kind) && !item.table && table && (
                <Choice
                  id={`${id}-table`}
                  label={t("choice.table")}
                  value={table.name}
                  options={(item.kind === "sum"
                    ? tables.filter((known) => known.numbers?.length)
                    : tables
                  ).map((known) => known.name)}
                  onChange={onTable}
                  create={another("table")}
                />
              )}
              {item.kind === "launch" && !item.workflow && workflow && (
                <Choice
                  id={`${id}-workflow`}
                  label={t("common:words.workflow")}
                  value={workflow.slug}
                  options={workflows.map((known) => known.slug)}
                  onChange={onWorkflow}
                  create={undefined}
                />
              )}
              {item.kind === "call" && !item.step && step && (
                <Choice
                  id={`${id}-function`}
                  label={t("choice.function")}
                  value={stepName(step)}
                  options={functions.map(stepName)}
                  onChange={onStep}
                  create={another("function")}
                />
              )}
              {"code" in preview && (
                <>
                  <h3 className={heading}>{t("add.code")}</h3>
                  <CodeText code={preview.code} className="text-xs" />
                </>
              )}
              {name !== undefined && (
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Type aria-hidden className="size-3.5" />
                  <Trans
                    t={t}
                    i18nKey="add.nameGiven"
                    values={{ name }}
                    components={{
                      part: <span className="font-mono text-foreground" />,
                      hint: <span />,
                    }}
                  />
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The menu that adds a part where its opener says: after a part, first in a block, at the end. The
 * field filters the kinds by their name or what they do; ↑ ↓ move, Entrée adds, Échap closes. A
 * kind that cannot go there is left out. One whose table, event or function the project lacks
 * stays: chosen, it opens the dialog that creates one, then adds the part on it once the index
 * reads it, its drawer open. Each opening starts afresh.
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
  indexed,
  create,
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
  /** The files the index knows elements of, drafts included: a file created is read once there. */
  indexed?: ReadonlySet<string>;
  /** Where what a kind needs is created; undefined, the menu creates nothing. */
  create?: CreateHere | undefined;
  /** Another edit is on its way: the part is added once it has landed. */
  waiting?: boolean;
  /** What a part would write here, in the code as last read. */
  preview: (part: NewPart) => AddPreview;
  /** Adds the part; why it could not be, said in the menu. */
  onAdd: (part: NewPart) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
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
  // The dialog that creates what an item needs, the menu closed meanwhile; then the file it made,
  // until the index reads it and the part is added on it.
  const [creating, setCreating] = useState<{ need: Need; item: Item }>();
  const [awaiting, setAwaiting] = useState<{ item: Item; path: string }>();
  // Why the part was not added after a creation: said by the menu opened again.
  const [carried, setCarried] = useState<string>();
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
      setError(carried);
      setCarried(undefined);
    }
  }
  const event = events.find((known) => known.name === eventName) ?? events[0];
  const table = tables.find((known) => known.name === tableName) ?? tables[0];
  const workflow = workflows.find((known) => known.slug === workflowSlug) ?? workflows[0];
  const step = functions.find((known) => stepName(known) === stepChosen) ?? functions[0];
  const creates = create !== undefined;
  // After « Appels », the workflows and the functions of the project, each one click
  // (V3-ajouter-etape).
  const catalogue = useMemo(
    () =>
      CATALOGUE.flatMap(({ id: section, kinds }) => [
        { label: t(`add.groups.${section}`), items: kinds.map(itemOf) },
        ...(section === "calls" && workflows.length > 0
          ? [{ label: t("add.groups.workflows"), items: workflows.map(launching) }]
          : []),
        ...(section === "calls" && functions.length > 0
          ? [{ label: t("add.groups.functions"), items: functions.map(calling) }]
          : []),
      ]),
    [workflows, functions, t],
  );

  // What each item would write here: once per reading of the code, and per event, table,
  // workflow or function chosen. One whose table, event or function the project lacks offers to
  // create it, when it would go here once made.
  const previews = useMemo(() => {
    const all = new Map<string, Offer>();
    for (const group of catalogue) {
      for (const item of group.items) {
        const part = partOf(
          item.kind,
          event,
          tableFor(item.kind, tables, table),
          item.workflow ?? workflow,
          item.step ?? step,
        );
        if (typeof part !== "string") {
          all.set(idOf(item), preview(part));
          continue;
        }
        const need = needOf(item.kind);
        const made = partOf(item.kind, SOME_EVENT, SOME_TABLE, workflow, SOME_STEP);
        const fits =
          creates &&
          need !== undefined &&
          typeof made !== "string" &&
          !("refused" in preview(made));
        all.set(idOf(item), fits ? { needs: need } : { refused: part });
      }
    }
    return all;
  }, [catalogue, preview, event, tables, table, workflow, step, creates]);

  // With words in the field, an item per event or table whose name they find, on it, after its
  // kind: found by the name, or by the kind's words and the name when the kind alone is not (one
  // looking for « Émettre » gets the kind, its event chosen in its preview). Only those found are
  // written to preview, and only those that go here.
  const words = folded(query.trim());
  const named = useMemo(() => {
    const items = new Map<string, Item[]>();
    const offers = new Map<string, Offer>();
    if (words === "") return { items, offers };
    for (const group of catalogue) {
      for (const item of group.items) {
        const label = namedOf(item.kind);
        if (!label) continue;
        const kindFound = folded(`${item.label} ${item.does}`).includes(words);
        const found: Item[] = [];
        const ones: Item[] =
          needOf(item.kind) === "event"
            ? events.map((known) => ({ ...item, event: known, label: label(known.name) }))
            : tables.map((known) => ({ ...item, table: known, label: label(known.name) }));
        for (const one of ones) {
          const name = one.event?.name ?? one.table?.name ?? "";
          if (!folded(name).includes(words) && (kindFound || !folded(one.label).includes(words)))
            continue;
          const part = partOf(item.kind, one.event ?? event, one.table ?? table, workflow, step);
          const offer = typeof part === "string" ? undefined : preview(part);
          if (!offer || "refused" in offer) continue;
          const id = `${item.kind}:${name}`;
          offers.set(id, offer);
          found.push({ ...one, id });
        }
        if (found.length > 0) items.set(idOf(item), found);
      }
    }
    return { items, offers };
  }, [words, catalogue, events, tables, event, table, workflow, step, preview]);
  const offerOf = (item: Item) => previews.get(idOf(item)) ?? named.offers.get(idOf(item));

  // The items that go here, those the field finds.
  const groups = catalogue
    .map((group) => ({
      label: group.label,
      items: group.items.flatMap((item) => {
        const found = previews.get(idOf(item));
        const kept =
          found !== undefined &&
          !("refused" in found) &&
          (words === "" || folded(`${item.label} ${item.does}`).includes(words));
        return [...(kept ? [item] : []), ...(named.items.get(idOf(item)) ?? [])];
      }),
    }))
    .filter((group) => group.items.length > 0);
  const shown = groups.flatMap((group) => group.items);
  const current = shown.find((item) => idOf(item) === active) ?? shown[0];
  const currentPreview = current && offerOf(current);
  const optionId = (item: Item) => `${id}-${idOf(item)}`;

  /** Opens the dialog that creates what `item` needs: the menu closes meanwhile. */
  const startCreating = (need: Need, item: Item) => {
    if (!create || busy || waiting) return;
    setError(undefined);
    setCreating({ need, item });
    onOpenChange(false);
  };
  /** Opens the menu again, saying why. */
  const reopen = (why: string | undefined) => {
    setCarried(why);
    onOpenChange(true);
  };

  const add = async (item: Item | undefined) => {
    const found = item && offerOf(item);
    if (!found || "refused" in found || busy || waiting) return;
    if ("needs" in found) {
      startCreating(found.needs, item);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const why = await onAdd(found.part);
      if (why) setError(why);
      else onOpenChange(false);
    } catch (failure) {
      console.error(failure);
      setError(writeFailed());
    } finally {
      setBusy(false);
    }
  };

  // Once the index reads what was created, the part is added on it, its drawer open; one the
  // index reads that does not go here (a function no module of this workflow provides) is said.
  useEffect(() => {
    if (!awaiting || busy || waiting) return;
    const { item, path } = awaiting;
    const need = needOf(item.kind);
    const made =
      need === "table"
        ? tables.find((known) => known.path === path)
        : need === "event"
          ? events.find((known) => known.path === path)
          : functions.find((known) => known.path === path);
    if (!made) {
      if (indexed?.has(path)) {
        setAwaiting(undefined);
        reopen(
          need === "function"
            ? t("add.functionNotProvided", { file: fileName(path) })
            : t("add.notUsable", { file: fileName(path) }),
        );
      }
      return;
    }
    setAwaiting(undefined);
    const part = partOf(
      item.kind,
      need === "event" ? (made as KnownEvent) : event,
      need === "table" ? (made as KnownTable) : tableFor(item.kind, tables, table),
      item.workflow ?? workflow,
      need === "function" ? (made as KnownFunctionStep) : step,
    );
    const found = typeof part === "string" ? { refused: part } : preview(part);
    if ("refused" in found) {
      reopen(found.refused);
      return;
    }
    setBusy(true);
    onAdd(found.part)
      .then(
        (why) => {
          if (why) reopen(why);
        },
        (failure: unknown) => {
          console.error(failure);
          reopen(writeFailed());
        },
      )
      .finally(() => setBusy(false));
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the creation and the lists: the callbacks change at each render
  }, [awaiting, busy, waiting, tables, events, functions, indexed]);
  // A creation the index does not read in time: the menu says so, the file stays a draft.
  useEffect(() => {
    if (!awaiting) return;
    const timer = setTimeout(() => {
      setAwaiting(undefined);
      reopen(t("add.notReadYet", { file: fileName(awaiting.path) }));
    }, CREATED_READ_MS);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the creation awaited, once
  }, [awaiting]);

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

  const dialogs = create && (
    <>
      {(
        [
          ["table", NewTableDialog],
          ["event", NewEventDialog],
          ["function", NewFunctionDialog],
        ] as const
      ).map(([need, NewDialog]) => (
        <NewDialog
          key={need}
          projectId={create.projectId}
          branch={create.branch}
          folder={create.folder}
          drafts={create.drafts}
          open={creating?.need === need}
          // Given up: back to the menu, as it was left.
          onOpenChange={(next) => {
            if (next || !creating) return;
            setCreating(undefined);
            reopen(undefined);
          }}
          onCreated={(path) => {
            if (creating) setAwaiting({ item: creating.item, path });
            setCreating(undefined);
          }}
        />
      ))}
    </>
  );

  return (
    <>
      <PopoverRoot
        open={open}
        onOpenChange={(next) => {
          if (!busy) onOpenChange(next);
        }}
      >
        <PopoverPopup
          anchor={anchor}
          label={t("place.addIn", { where })}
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
                aria-label={t("add.filter")}
                aria-expanded
                aria-controls={`${id}-list`}
                aria-activedescendant={current ? optionId(current) : undefined}
                aria-autocomplete="list"
                value={query}
                placeholder={t("add.filterHint")}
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
              aria-label={t("add.parts")}
              className="flex w-60 flex-none flex-col overflow-y-auto border-r px-1.5 pt-0.5 pb-2 max-sm:w-full max-sm:border-r-0"
            >
              {shown.length === 0 && (
                <p className="px-2.5 py-3 text-xs text-muted-foreground">
                  {t("add.none", { query: query.trim() })}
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
                    const needs = offerOf(item);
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
                            {needs && "needs" in needs ? t("add.enterCreates") : t("add.enter")}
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
                table={tableFor(current.kind, tables, table)}
                onTable={setTableName}
                workflows={workflows}
                workflow={workflow}
                onWorkflow={setWorkflowSlug}
                functions={functions}
                step={step}
                onStep={setStepChosen}
                onCreate={create && ((need) => startCreating(need, current))}
              />
            )}
          </div>
          <div className="flex flex-col gap-1.5 border-t px-3 py-2 text-[11.5px] text-muted-foreground">
            {error && <FormError message={error} />}
            {waiting && <p role="status">{t("add.waiting")}</p>}
            <p className="self-end whitespace-nowrap max-sm:hidden">{t("add.keys")}</p>
          </div>
        </PopoverPopup>
      </PopoverRoot>
      {dialogs}
    </>
  );
}
