import type { SchemaField, SchemaShape } from "@repo/element-index";
import { useId } from "react";

import {
  type Constrain,
  ConstraintsButton,
  constrainable,
} from "#src/components/field-constraints";
import { countOf, formatCount } from "#src/lib/format";
import { cn } from "#src/lib/utils";

// The fields of a schema as a table (G3 of the big test: one system wherever there are fields):
// each field's type, whether it is a list (« Tableau ») or may be left out, and its constraints as
// chips, as element-index reads them from its zod. Where the file is written, the button after
// them opens the popover « Contraintes · <champ> », which writes them (field-constraints.tsx).

const TYPES: Record<Exclude<SchemaField["type"], "enum" | "code">, string> = {
  text: "texte",
  number: "nombre",
  boolean: "booléen",
  date: "date",
  object: "objet",
};

/** The formats of a text, in the words of the popover's « Format ». */
const FORMATS: Record<string, string> = {
  email: "email",
  url: "url",
  uuid: "uuid",
  date: "date",
  datetime: "date et heure",
  ip: "ip",
};

/** The type of a field in words: « texte », « liste · 3 valeurs »; none for a schema in code. */
export function typeWords(field: SchemaField) {
  switch (field.type) {
    case "enum":
      return field.values
        ? `liste · ${countOf(field.values.length, "valeur")}`
        : "liste de valeurs";
    case "code":
      return undefined;
    default:
      return TYPES[field.type];
  }
}

/** A constraint as a chip: its words, and the code it stands for when the words do not say it. */
export interface Chip {
  label: string;
  title?: string;
}

/** « 3–80 car. », « 2 éléments min. »: a range, or the one bound there is. */
function range(min: number | undefined, max: number | undefined, one: string, many: string) {
  if (min !== undefined && max !== undefined) {
    return min === max
      ? countOf(min, one, many)
      : `${formatCount(min)}–${formatCount(max)} ${many}`;
  }
  if (min !== undefined) return `${countOf(min, one, many)} min.`;
  if (max !== undefined) return `${countOf(max, one, many)} max.`;
  return undefined;
}

/**
 * The constraints of a field as chips, in the order of the popover: its format, its bounds, whole
 * or a multiple, its pattern, how many elements its list holds, its default, then its rules in
 * code.
 */
export function chipsOf(field: SchemaField): Chip[] {
  const chips: Chip[] = [];
  if (field.format) chips.push({ label: FORMATS[field.format] ?? field.format });
  if (field.type === "text") {
    const length = range(field.min?.value, field.max?.value, "car.", "car.");
    if (length) chips.push({ label: length });
  } else {
    if (field.min) {
      chips.push({ label: `${field.min.exclusive ? ">" : "≥"} ${formatCount(field.min.value)}` });
    }
    if (field.max) {
      chips.push({ label: `${field.max.exclusive ? "<" : "≤"} ${formatCount(field.max.value)}` });
    }
  }
  if (field.int) chips.push({ label: "entier" });
  if (field.multipleOf !== undefined) {
    chips.push({ label: `multiple de ${formatCount(field.multipleOf)}` });
  }
  if (field.pattern) chips.push({ label: "motif", title: field.pattern });
  const items = range(field.items?.min, field.items?.max, "élément", "éléments");
  if (items) chips.push({ label: items });
  if (field.defaultCode !== undefined) {
    chips.push({ label: `défaut : ${field.defaultCode}`, title: field.defaultCode });
  }
  for (const rule of field.rules ?? []) {
    chips.push({ label: `code : ${rule.name}`, title: rule.code });
  }
  return chips;
}

/** The constraints as a list: none drawn when there is none. */
function Chips({ chips }: { chips: readonly Chip[] }) {
  if (chips.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1">
      {chips.map((chip, index) => (
        <li
          // oxlint-disable-next-line react/no-array-index-key -- two rules may share a method
          key={index}
          title={chip.title}
          className="inline-flex h-5 max-w-56 items-center truncate rounded-md border bg-muted px-1.5 font-mono text-[11px] text-foreground/85"
        >
          {chip.label}
        </li>
      ))}
    </ul>
  );
}

const YesNo = ({ yes }: { yes: boolean | undefined }) =>
  yes ? <span>oui</span> : <span className="text-muted-foreground">non</span>;

/**
 * The fields of a schema (G3): Champ, Type, Tableau, Facultatif, Contraintes. The rules on all of
 * them follow, as « Contraintes sur l'ensemble ». With `onConstrain`, the constraints of a field
 * change in its popover; read only without.
 */
export function FieldTable({
  shape,
  label,
  onConstrain,
  disabled = false,
}: {
  shape: SchemaShape;
  label: string;
  onConstrain?: Constrain | undefined;
  /** Nothing is written now: the file is read only, or a merge is on its way. */
  disabled?: boolean;
}) {
  const id = useId();
  const head = "px-3 py-1.5 font-medium whitespace-nowrap";
  const cell = "px-3 py-1.5 align-top text-xs";
  return (
    <>
      <div className="overflow-x-auto rounded-lg border">
        <table aria-label={label} className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className={head}>
                Champ
              </th>
              <th scope="col" className={head}>
                Type
              </th>
              <th scope="col" className={head}>
                Tableau
              </th>
              <th scope="col" className={head}>
                Facultatif
              </th>
              {/* The rest of the width: its chips wrap there, the other columns as wide as they read. */}
              <th scope="col" className={cn(head, "w-full")}>
                Contraintes
              </th>
            </tr>
          </thead>
          <tbody>
            {shape.fields.map((field) => {
              const type = typeWords(field);
              // The fields of an object follow it, under its path: `items[].product_id`.
              const path = field.parent === undefined ? "" : `${field.parent}.`;
              return (
                <tr key={`${path}${field.name}`} className="border-t">
                  <th
                    scope="row"
                    className={cn(cell, "text-left font-mono font-normal whitespace-nowrap")}
                  >
                    {path && <span className="text-muted-foreground">{path}</span>}
                    {field.name}
                  </th>
                  <td className={cn(cell, "whitespace-nowrap")}>
                    {type ?? (
                      // What the reader does not read: its zod says what it is.
                      <code
                        title={field.code}
                        className="block max-w-36 truncate font-mono text-muted-foreground"
                      >
                        {field.code}
                      </code>
                    )}
                  </td>
                  <td className={cell}>
                    <YesNo yes={field.array} />
                  </td>
                  <td className={cell}>
                    <YesNo yes={field.optional} />
                  </td>
                  <td className={cell}>
                    <div className="flex items-start gap-1">
                      <Chips chips={chipsOf(field)} />
                      {onConstrain && constrainable(field) && (
                        <ConstraintsButton
                          field={field}
                          disabled={disabled}
                          onConstrain={onConstrain}
                        />
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {shape.rules && (
        <div role="group" aria-labelledby={id} className="flex flex-wrap items-center gap-2">
          <span id={id} className="text-xs font-medium text-muted-foreground">
            Contraintes sur l'ensemble · {shape.rules.length}
          </span>
          <Chips
            chips={shape.rules.map((rule) => ({ label: `code : ${rule.name}`, title: rule.code }))}
          />
        </div>
      )}
    </>
  );
}
