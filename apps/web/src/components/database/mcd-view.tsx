import { Link } from "@tanstack/react-router";
import { CodeXml } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AdminTablesTablesItem } from "#src/api/generated/api.schemas";
import { shortType } from "#src/components/database/column-kinds";
import { buttonVariants } from "#src/components/ui/button";
import { i18n } from "#src/i18n/i18n";
import { projectEditorLink } from "#src/lib/links";
import {
  BOX_WIDTH,
  type Diagram,
  diagramOf,
  HEADER_HEIGHT,
  type PlacedTable,
  type Relation,
  ROW_HEIGHT,
} from "#src/lib/mcd-layout";
import { cn } from "#src/lib/utils";

/** Around the diagram, inside its frame: room for the loops of a table that points at itself. */
const MARGIN = 32;
/** How far a loop of a table on itself goes out of its box. */
const LOOP = 24;

/** The middle of the row of `column` in a placed table, from the top of the diagram. */
function rowY(placed: PlacedTable, column: string) {
  const index = placed.table.columns.findIndex((item) => item.name === column);
  return placed.y + HEADER_HEIGHT + Math.max(0, index) * ROW_HEIGHT + ROW_HEIGHT / 2;
}

/**
 * The line of a relation: from the row of the key that points (the many side) to the row of the
 * key it points at, from the side of a box that faces the other; a table on itself, a loop on its
 * right.
 */
function pathOf(relation: Relation, byName: ReadonlyMap<string, PlacedTable>) {
  const from = byName.get(relation.from)!;
  const to = byName.get(relation.to)!;
  const y1 = rowY(from, relation.columns[0]!);
  const y2 = rowY(to, relation.foreignColumns[0]!);
  if (from === to || from.x === to.x) {
    // The right side of both: a loop out and back.
    const x = from.x + BOX_WIDTH;
    return {
      d: `M ${x} ${y1} C ${x + LOOP * 2} ${y1}, ${x + LOOP * 2} ${y2}, ${x} ${y2}`,
      start: { x: x + 6, y: y1 - 6 },
      end: { x: x + 6, y: y2 - 6 },
    };
  }
  const rightward = from.x < to.x;
  const x1 = rightward ? from.x + BOX_WIDTH : from.x;
  const x2 = rightward ? to.x : to.x + BOX_WIDTH;
  const middle = (x1 + x2) / 2;
  return {
    d: `M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2}`,
    start: { x: x1 + (rightward ? 6 : -14), y: y1 - 6 },
    end: { x: x2 + (rightward ? -14 : 6), y: y2 - 6 },
  };
}

/** A relation said in words, as the list under the diagram and the title of its line say it. */
export function relationSaid(relation: Relation) {
  const pairs = relation.columns
    .map(
      (column, index) =>
        `${relation.from}.${column} → ${relation.to}.${relation.foreignColumns[index]}`,
    )
    .join(", ");
  const many = i18n.t(`database:schema.${relation.one ? "oneToOne" : "oneToMany"}`);
  return `${pairs} · ${many}`;
}

/** A table in its box: its name and how many columns, then each column, its keys marked. */
function TableBox({ placed }: { placed: PlacedTable }) {
  const { t } = useTranslation("database");
  const { table } = placed;
  const foreign = new Set(table.foreignKeys.flatMap((key) => key.columns));
  const id = `mcd-${table.name}`;
  return (
    <section
      aria-labelledby={id}
      className="absolute flex flex-col overflow-hidden rounded-lg border bg-card shadow-xs"
      style={{
        left: placed.x + MARGIN,
        top: placed.y + MARGIN,
        width: BOX_WIDTH,
        height: placed.height,
      }}
    >
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/60 px-3"
        style={{ height: HEADER_HEIGHT }}
      >
        {/* The name alone names the box: its count of columns follows it. */}
        <h3 id={id} className="truncate font-mono text-sm font-semibold" title={table.name}>
          {table.name}
        </h3>
        <span className="shrink-0 text-xs text-muted-foreground">
          {t("schema.columns", { count: table.columns.length })}
        </span>
      </div>
      <ul>
        {table.columns.map((column) => {
          const keys = [
            table.primaryKey.includes(column.name) && "PK",
            foreign.has(column.name) && "FK",
          ].filter((key): key is string => key !== false);
          const short = shortType(column.type);
          return (
            <li
              key={column.name}
              className="flex items-center gap-2 px-3 text-xs"
              style={{ height: ROW_HEIGHT }}
              // Both in full, and the short type as the row writes it, which a narrow box cuts.
              title={`${column.name} ${column.type}${short === column.type ? "" : ` (${short})`}`}
            >
              <span className="flex w-9 shrink-0 gap-0.5">
                {keys.map((key) => (
                  <abbr
                    key={key}
                    title={key === "PK" ? t("primaryKey") : t("foreignKey")}
                    className={cn(
                      "rounded px-1 font-mono text-[0.625rem] font-semibold no-underline",
                      key === "PK" ? "bg-primary/12 text-primary" : "bg-muted text-foreground",
                    )}
                  >
                    {key}
                  </abbr>
                ))}
              </span>
              {/* The name has the room first: the type, written short, gives up its own before
                  the name gives any (`created_at` was cut to « c » by its type). The row's title
                  says both in full. */}
              <span className="min-w-0 truncate font-mono">{column.name}</span>
              <span className="ml-auto min-w-[4ch] shrink-[100] truncate font-mono text-muted-foreground">
                {short}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * The tables of the code and their relations, drawn: a table pointed at stands left of those that
 * point at it. The lines are drawn only: each relation is also said in a list under the diagram,
 * which a screen reader reads. The schema is changed in the editor, on its tables, where the
 * migration is made at the commit (ADR 0020): a link leads there, on the branch of the environment.
 */
export function McdView({
  tables,
  project,
  branch,
}: {
  tables: readonly AdminTablesTablesItem[];
  /** The slug of the project, whose editor the link opens. */
  project: string;
  /** The branch of the environment; its default branch when it follows none. */
  branch: string | undefined;
}) {
  const { t } = useTranslation("database");
  const diagram: Diagram = diagramOf(tables);
  const byName = new Map(diagram.tables.map((placed) => [placed.table.name, placed]));
  const width = diagram.width + MARGIN * 2 + LOOP * 2;
  const height = diagram.height + MARGIN * 2;
  if (tables.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("noTable")}</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      {/* A scroller of its own, reached by the keyboard too: the arrows scroll a wide diagram. */}
      <div
        role="group"
        aria-label={t("schema.label")}
        tabIndex={0}
        data-scroll=""
        className="overflow-auto rounded-xl border bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="relative" style={{ width, height }}>
          <svg
            aria-hidden
            width={width}
            height={height}
            className="absolute inset-0 text-muted-foreground"
          >
            <g transform={`translate(${MARGIN} ${MARGIN})`}>
              {diagram.relations.map((relation) => {
                const path = pathOf(relation, byName);
                return (
                  <g key={`${relation.from}.${relation.columns.join(",")}`}>
                    <path d={path.d} fill="none" stroke="currentColor" strokeWidth={1.5} />
                    <text
                      x={path.start.x}
                      y={path.start.y}
                      className="fill-current text-[0.625rem]"
                    >
                      {relation.one ? "1" : "N"}
                    </text>
                    <text x={path.end.x} y={path.end.y} className="fill-current text-[0.625rem]">
                      1
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
          {diagram.tables.map((placed) => (
            <TableBox key={placed.table.name} placed={placed} />
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          <abbr className="mr-1 rounded bg-primary/12 px-1 font-mono font-semibold text-primary no-underline">
            PK
          </abbr>
          {t("primaryKey")}
        </span>
        <span>
          <abbr className="mr-1 rounded bg-muted px-1 font-mono font-semibold text-foreground no-underline">
            FK
          </abbr>
          {t("foreignKey")}
        </span>
      </div>
      <section aria-labelledby="mcd-relations" className="flex flex-col gap-1.5">
        <h3 id="mcd-relations" className="text-sm font-semibold">
          {t("schema.relations")}
        </h3>
        {diagram.relations.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("schema.noRelation")}</p>
        ) : (
          <ul className="flex flex-col gap-1 font-mono text-xs">
            {diagram.relations.map((relation) => (
              <li key={`${relation.from}.${relation.columns.join(",")}`}>
                {relationSaid(relation)}
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-3">
        <p className="text-sm text-muted-foreground">{t("schema.hint")}</p>
        <Link
          {...projectEditorLink(project, { branch })}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <CodeXml aria-hidden /> {t("schema.edit")}
        </Link>
      </div>
    </div>
  );
}
