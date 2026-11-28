import { Autocomplete } from "@base-ui/react/autocomplete";
import type {
  Fields,
  FieldsIn,
  HttpRequest,
  OutlineNode,
  ScopeName,
  Value,
  ValueInput,
} from "@repo/element-index";
import { Plus, X } from "lucide-react";
import { type ReactNode, useId, useMemo, useState } from "react";

import { type MakeEdit, type PartAt, WRITE_FAILED } from "#src/components/organigram/part-settings";
import { Button } from "#src/components/ui/button";
import { FieldDescription, FieldError } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { menuItem } from "#src/components/ui/menu";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { cn } from "#src/lib/utils";

// The values of a part in its drawer (V3-valeur): the condition of an if, what an emission sends,
// what a wait matches, what an HTTP step sends. Each value is a reference to a name the code has
// there, a fixed value, or an expression; the writer checks it and writes it in the code.

/** What the drawer knows of the file around a part, for its values. */
export interface ValuesContext {
  /** The names the code has at an offset of the text the outline was read in. */
  namesAt: (offset: number) => ScopeName[];
  /** The fields of what starts the workflow, when the index knows them: `input.order_id`. */
  inputFields: readonly string[];
  /** The fields of the event a part emits or waits for, when the index knows them. */
  eventFields: (node: OutlineNode) => readonly string[];
}

type Mode = Value["kind"];
type FixedType = "text" | "number" | "boolean" | "null";

const MODES: { value: Mode; label: string }[] = [
  { value: "reference", label: "Référence" },
  { value: "fixed", label: "Valeur fixe" },
  { value: "expression", label: "Expression" },
];

/** Where a name comes from, as its group in the list of references. */
const ORIGINS: Record<ScopeName["origin"], string> = {
  input: "Entrée",
  parameter: "Paramètres",
  step: "Étapes",
  wait: "Événements reçus",
  loop: "Boucle",
  variable: "Variables",
};

/** The headers an HTTP step often sends. */
const HEADERS = ["Accept", "Authorization", "Content-Type", "Idempotency-Key"];

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

interface Suggestion {
  value: string;
  hint?: string | undefined;
}

/** The names a reference can take, by where they come from; the input with its fields. */
function referenceGroups(names: readonly ScopeName[], inputFields: readonly string[]) {
  const groups = new Map<string, Suggestion[]>();
  for (const name of names) {
    const group = ORIGINS[name.origin];
    const items = groups.get(group) ?? [];
    items.push({ value: name.name, hint: name.type });
    if (name.origin === "input") {
      for (const field of inputFields) items.push({ value: `${name.name}.${field}` });
    }
    groups.set(group, items);
  }
  return [...groups].map(([value, items]) => ({ value, items }));
}

/** What a value is, as the writer takes it. */
function inputOf(value: Value | undefined): ValueInput | undefined {
  if (!value) return undefined;
  if (value.kind === "reference") return { reference: value.code };
  if (value.kind === "fixed") return { fixed: value.fixed };
  return { expression: value.code };
}

/** The drafts of each mode, from what the code says. */
function draftsOf(value: Value | undefined) {
  const fixed = value?.kind === "fixed" ? value.fixed : undefined;
  const type: FixedType =
    fixed === null
      ? "null"
      : typeof fixed === "number"
        ? "number"
        : typeof fixed === "boolean"
          ? "boolean"
          : "text";
  return {
    reference: value?.kind === "reference" ? value.code : "",
    type,
    text: typeof fixed === "string" ? fixed : "",
    number: typeof fixed === "number" ? String(fixed) : "",
    boolean: typeof fixed === "boolean" ? String(fixed) : "true",
    // What the code says, whatever it is: an expression starts from it.
    expression: value?.code ?? "",
  };
}

type Drafts = ReturnType<typeof draftsOf>;

/** What the drafts of a mode give, or nothing yet. */
function inputFrom(mode: Mode, drafts: Drafts): ValueInput | undefined {
  switch (mode) {
    case "reference":
      return drafts.reference.trim() === "" ? undefined : { reference: drafts.reference.trim() };
    case "expression":
      return drafts.expression.trim() === "" ? undefined : { expression: drafts.expression.trim() };
    case "fixed":
      switch (drafts.type) {
        case "text":
          return { fixed: drafts.text };
        case "number":
          return drafts.number.trim() === "" ? undefined : { fixed: Number(drafts.number.trim()) };
        case "boolean":
          return { fixed: drafts.boolean === "true" };
        case "null":
          return { fixed: null };
      }
  }
}

/**
 * A value: a reference to a name the code has there (picked in a list, or typed), a fixed value
 * of a type, or an expression. It is written when its field is left, on Entrée, when a name is
 * picked, or when a choice of type or of yes and no changes; it says there why it could not be.
 */
export function ValueEditor({
  label,
  value,
  names,
  inputFields,
  hint,
  disabled,
  onCommit,
}: {
  label: string;
  /** What the code says; none for a value still to give. */
  value: Value | undefined;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  hint?: ReactNode;
  disabled: boolean;
  onCommit: (value: ValueInput) => Promise<string | undefined>;
}) {
  const id = useId();
  const [mode, setMode] = useState<Mode>(value?.kind ?? "reference");
  const [drafts, setDrafts] = useState(() => draftsOf(value));
  const [shown, setShown] = useState(value?.code);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // What was written last, until the code is read again with it: not written twice.
  const [sent, setSent] = useState<string>();
  if (value?.code !== shown) {
    setShown(value?.code);
    setMode(value?.kind ?? "reference");
    setDrafts(draftsOf(value));
    setError(undefined);
    setSent(undefined);
  }
  const groups = useMemo(() => referenceGroups(names, inputFields), [names, inputFields]);
  const draft = (change: Partial<Drafts>) => {
    setDrafts((current) => ({ ...current, ...change }));
    setError(undefined);
  };
  const commit = async (next = inputFrom(mode, drafts)) => {
    const key = JSON.stringify(next);
    if (disabled || busy || !next || key === JSON.stringify(inputOf(value)) || key === sent) {
      return;
    }
    setBusy(true);
    try {
      const why = await onCommit(next);
      setError(why);
      if (why === undefined) setSent(key);
    } catch (failure) {
      console.error(failure);
      setError(WRITE_FAILED);
    } finally {
      setBusy(false);
    }
  };
  const keys = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void commit();
    }
  };
  const describedBy = [hint !== undefined && `${id}-hint`, error && `${id}-error`]
    .filter(Boolean)
    .join(" ");
  const field = {
    id,
    disabled,
    // While it is written: read only, not disabled, so that it keeps the focus.
    readOnly: busy,
    "aria-busy": busy || undefined,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy || undefined,
  };
  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      data-invalid={error ? true : undefined}
      className="flex flex-col gap-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          id={`${id}-label`}
          htmlFor={id}
          className="text-xs font-medium text-muted-foreground"
        >
          {label}
        </label>
        <Segmented
          label={`${label} : sa sorte`}
          size="sm"
          value={mode}
          options={MODES}
          disabled={disabled}
          onChange={(next) => {
            setMode(next);
            setError(undefined);
          }}
        />
      </div>
      {mode === "reference" && (
        <Autocomplete.Root
          items={groups}
          value={drafts.reference}
          itemToStringValue={(item: Suggestion) => item.value}
          onValueChange={(next, details) => {
            draft({ reference: next });
            // A name picked in the list is written at once.
            if (details.reason === "item-press") void commit({ reference: next });
          }}
        >
          <Autocomplete.Input
            {...field}
            placeholder="Choisir une valeur"
            className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 font-mono text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/14"
            onBlur={() => void commit()}
            onKeyDown={keys}
          />
          <Autocomplete.Portal>
            <Autocomplete.Positioner className="z-50 outline-hidden" sideOffset={4} align="start">
              <Autocomplete.Popup className="w-[max(var(--anchor-width),16rem)] max-w-(--available-width) rounded-[10px] border bg-popover py-1 text-popover-foreground shadow-lg data-empty:hidden">
                <Autocomplete.List className="max-h-[min(18rem,var(--available-height))] overflow-y-auto overscroll-contain">
                  {(group: { value: string; items: Suggestion[] }) => (
                    <Autocomplete.Group key={group.value} items={group.items} className="py-1">
                      <Autocomplete.GroupLabel className="px-3 py-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">
                        {group.value}
                      </Autocomplete.GroupLabel>
                      <Autocomplete.Collection>
                        {(item: Suggestion) => (
                          <Autocomplete.Item
                            key={item.value}
                            value={item}
                            className={cn(
                              menuItem,
                              "mx-1 flex justify-between gap-3 px-2 font-mono text-xs",
                            )}
                          >
                            <span className="truncate">{item.value}</span>
                            {item.hint && (
                              <span className="truncate text-muted-foreground">{item.hint}</span>
                            )}
                          </Autocomplete.Item>
                        )}
                      </Autocomplete.Collection>
                    </Autocomplete.Group>
                  )}
                </Autocomplete.List>
              </Autocomplete.Popup>
            </Autocomplete.Positioner>
          </Autocomplete.Portal>
        </Autocomplete.Root>
      )}
      {mode === "fixed" && (
        <div className="flex gap-2">
          <Select
            aria-label={`${label} : son type`}
            value={drafts.type}
            disabled={disabled}
            wrapperClassName="w-28 shrink-0"
            onChange={(event) => {
              const type = event.target.value as FixedType;
              const next = { ...drafts, type };
              setDrafts(next);
              setError(undefined);
              // Yes, no and null have nothing more to type.
              if (type === "boolean" || type === "null") void commit(inputFrom("fixed", next));
            }}
          >
            <option value="text">Texte</option>
            <option value="number">Nombre</option>
            <option value="boolean">Oui ou non</option>
            <option value="null">Rien (null)</option>
          </Select>
          {drafts.type === "text" && (
            <Input
              {...field}
              value={drafts.text}
              onChange={(event) => draft({ text: event.target.value })}
              onBlur={() => void commit()}
              onKeyDown={keys}
            />
          )}
          {drafts.type === "number" && (
            <Input
              {...field}
              value={drafts.number}
              inputMode="decimal"
              onChange={(event) => draft({ number: event.target.value })}
              onBlur={() => void commit()}
              onKeyDown={keys}
            />
          )}
          {drafts.type === "boolean" && (
            <Select
              {...field}
              value={drafts.boolean}
              wrapperClassName="flex-1"
              onChange={(event) => {
                const next = { ...drafts, boolean: event.target.value };
                setDrafts(next);
                void commit(inputFrom("fixed", next));
              }}
            >
              <option value="true">Oui (true)</option>
              <option value="false">Non (false)</option>
            </Select>
          )}
        </div>
      )}
      {mode === "expression" && (
        <Input
          {...field}
          value={drafts.expression}
          placeholder="input.amount > 100"
          className="font-mono"
          onChange={(event) => draft({ expression: event.target.value })}
          onBlur={() => void commit()}
          onKeyDown={keys}
        />
      )}
      {hint !== undefined && (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {hint}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** A name typed or picked among those an event has. */
function NameInput({
  value,
  known,
  disabled,
  onChange,
}: {
  value: string;
  known: readonly string[];
  disabled: boolean;
  onChange: (name: string) => void;
}) {
  return (
    <Autocomplete.Root
      items={known as string[]}
      value={value}
      onValueChange={(next) => onChange(next)}
    >
      <Autocomplete.Input
        aria-label="Nom du champ"
        placeholder="Nom du champ"
        disabled={disabled}
        className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 font-mono text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/14"
      />
      <Autocomplete.Portal>
        <Autocomplete.Positioner className="z-50 outline-hidden" sideOffset={4} align="start">
          <Autocomplete.Popup className="w-(--anchor-width) rounded-[10px] border bg-popover py-1 text-popover-foreground shadow-lg data-empty:hidden">
            <Autocomplete.List className="max-h-[min(14rem,var(--available-height))] overflow-y-auto">
              {(name: string) => (
                <Autocomplete.Item
                  key={name}
                  value={name}
                  className={cn(menuItem, "mx-1 px-2 font-mono text-xs")}
                >
                  {name}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}

/**
 * The fields of an object the code writes (what an emission sends, what a wait matches, the
 * headers and the body of a request): each a value, taken off with its button; a new one is
 * named, then given its value, and written then.
 */
export function FieldsEditor({
  label,
  fields,
  known,
  names,
  inputFields,
  hint,
  disabled,
  onSet,
}: {
  label: string;
  fields: Fields | undefined;
  /** The names the fields can take, offered first: those of the event. */
  known: readonly string[];
  names: readonly ScopeName[];
  inputFields: readonly string[];
  hint?: ReactNode;
  disabled: boolean;
  /** Sets a field, or takes it off (`value` undefined). */
  onSet: (name: string, value: ValueInput | undefined) => Promise<string | undefined>;
}) {
  const id = useId();
  const [adding, setAdding] = useState<string>();
  const [error, setError] = useState<string>();
  const list = fields && "fields" in fields ? fields.fields : [];
  const free = known.filter((name) => !list.some((field) => field.name === name));
  const takeOff = async (name: string) => {
    try {
      setError(await onSet(name, undefined));
    } catch (failure) {
      console.error(failure);
      setError(WRITE_FAILED);
    }
  };
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="text-xs font-medium text-muted-foreground">
        {label}
      </h3>
      {hint !== undefined && <p className="-mt-1 text-xs text-muted-foreground">{hint}</p>}
      {fields && "code" in fields ? (
        <p className="text-xs text-muted-foreground">
          Écrit en code : <code className="font-mono break-all">{fields.code}</code>. Modifiez-le
          dans la vue Code.
        </p>
      ) : (
        <>
          {list.map((field) => (
            <div key={field.name} className="flex items-start gap-1 rounded-md border p-2">
              <div className="min-w-0 flex-1">
                <ValueEditor
                  label={field.name}
                  value={field.value}
                  names={names}
                  inputFields={inputFields}
                  disabled={disabled}
                  onCommit={(value) => onSet(field.name, value)}
                />
              </div>
              <IconButton
                label={`Retirer le champ ${field.name}`}
                disabled={disabled}
                onClick={() => void takeOff(field.name)}
              >
                <X aria-hidden />
              </IconButton>
            </div>
          ))}
          {adding !== undefined ? (
            <div className="flex flex-col gap-2 rounded-md border border-dashed p-2">
              <NameInput
                value={adding}
                known={free}
                disabled={disabled}
                onChange={(name) => setAdding(name)}
              />
              <ValueEditor
                label={adding.trim() || "Valeur"}
                value={undefined}
                names={names}
                inputFields={inputFields}
                disabled={disabled}
                onCommit={async (value) => {
                  const name = adding.trim();
                  if (name === "") return "Donnez d'abord un nom au champ.";
                  const why = await onSet(name, value);
                  if (why === undefined) setAdding(undefined);
                  return why;
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                className="self-start"
                onClick={() => setAdding(undefined)}
              >
                Annuler
              </Button>
            </div>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="self-start"
              disabled={disabled}
              onClick={() => {
                setAdding(free[0] ?? "");
                setError(undefined);
              }}
            >
              <Plus aria-hidden /> Ajouter un champ
            </Button>
          )}
        </>
      )}
      <FieldError className="text-xs">{error}</FieldError>
    </section>
  );
}

/** The method, the address, the headers and the body of an HTTP step. */
function RequestValues({
  request,
  part,
  names,
  inputFields,
  disabled,
  onEdit,
}: {
  request: HttpRequest;
  part: PartAt;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const id = useId();
  const [method, setMethod] = useState<string>();
  const [error, setError] = useState<string>();
  const set = (where: FieldsIn) => (name: string, value: ValueInput | undefined) =>
    onEdit({ kind: "field", ...part, in: where, name, value });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1" data-invalid={error ? true : undefined}>
        <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
          Méthode
        </label>
        <Select
          id={id}
          value={method ?? request.method ?? ""}
          disabled={disabled}
          wrapperClassName="w-32"
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => {
            const next = event.target.value;
            setMethod(next);
            setError(undefined);
            void onEdit({ kind: "request", ...part, method: next }).then(
              (why) => {
                if (why !== undefined) setError(why);
                setMethod(undefined);
              },
              (failure: unknown) => {
                console.error(failure);
                setError(WRITE_FAILED);
                setMethod(undefined);
              },
            );
          }}
        >
          {request.method === undefined && <option value="">—</option>}
          {METHODS.map((one) => (
            <option key={one}>{one}</option>
          ))}
        </Select>
        <FieldError id={`${id}-error`} className="text-xs">
          {error}
        </FieldError>
      </div>
      <ValueEditor
        label="Adresse"
        value={request.url}
        names={names}
        inputFields={inputFields}
        disabled={disabled}
        onCommit={(url) => onEdit({ kind: "request", ...part, url })}
      />
      <FieldsEditor
        label="En-têtes"
        fields={request.headers}
        known={HEADERS}
        names={names}
        inputFields={inputFields}
        disabled={disabled}
        onSet={set("headers")}
      />
      {request.body && "value" in request.body ? (
        <p className="text-xs text-muted-foreground">
          Le corps est la valeur <code className="font-mono">{request.body.value.code}</code> :
          modifiez-le dans la vue Code.
        </p>
      ) : (
        <FieldsEditor
          label="Corps"
          fields={request.body}
          known={[]}
          names={names}
          inputFields={inputFields}
          disabled={disabled}
          onSet={set("body")}
        />
      )}
    </div>
  );
}

/** Where the values of a part read their names: an HTTP step's call, or the part itself. */
const placeOfValues = (node: OutlineNode) =>
  node.kind === "step" && node.request ? node.request.at.from : node.at.from;

/** Whether the drawer writes values for this part. */
export const hasValues = (node: OutlineNode) =>
  (node.kind === "if" && node.test !== undefined) ||
  node.kind === "emit" ||
  node.kind === "wait" ||
  (node.kind === "step" && node.request !== undefined && !node.calls);

/** The values of a part, as fields of its drawer; none for a part that has none. */
export function PartValues({
  node,
  part,
  context,
  disabled,
  onEdit,
}: {
  node: OutlineNode;
  part: PartAt;
  context: ValuesContext;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const offset = placeOfValues(node);
  const names = useMemo(() => context.namesAt(offset), [context, offset]);
  const { inputFields } = context;
  switch (node.kind) {
    case "if":
      return node.test ? (
        <ValueEditor
          label="Condition"
          value={node.test}
          names={names}
          inputFields={inputFields}
          hint="Vraie : Alors ; fausse : Sinon."
          disabled={disabled}
          onCommit={(value) => onEdit({ kind: "condition", ...part, value })}
        />
      ) : null;
    case "emit":
      return (
        <FieldsEditor
          label="Données envoyées"
          fields={node.payload}
          known={context.eventFields(node)}
          names={names}
          inputFields={inputFields}
          disabled={disabled}
          onSet={(name, value) => onEdit({ kind: "field", ...part, in: "payload", name, value })}
        />
      );
    case "wait":
      return (
        <FieldsEditor
          label="Correspondance"
          fields={node.match}
          known={context.eventFields(node)}
          names={names}
          inputFields={inputFields}
          hint="Le run reprend avec l'événement dont ces champs ont ces valeurs ; sans champ, le premier qui vient."
          disabled={disabled}
          onSet={(name, value) => onEdit({ kind: "field", ...part, in: "match", name, value })}
        />
      );
    case "step":
      return node.request && !node.calls ? (
        <RequestValues
          request={node.request}
          part={part}
          names={names}
          inputFields={inputFields}
          disabled={disabled}
          onEdit={onEdit}
        />
      ) : null;
    default:
      return null;
  }
}
