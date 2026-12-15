import { createColumnHelper } from "@tanstack/react-table";

import type { AdminRunsRunsItem } from "#src/api/generated/api.schemas";
import { RunStatusLabel } from "#src/components/status";
import { Elapsed, Time } from "#src/components/time";
import { shortId } from "#src/lib/format";
import { runStatus } from "#src/lib/runs";
import { layoutFeatures } from "#src/lib/table-layout";
import { cn } from "#src/lib/utils";

/** The key of the layout of the table in the preferences. */
export const RUNS_TABLE = "runs";

const helper = createColumnHelper<typeof layoutFeatures, AdminRunsRunsItem>();

// One size for what is mono in a row: the workflow, the version, the id, the duration.
const MONO = "font-mono text-[0.8rem]";

/**
 * The columns a viewer may hide, move, size and pin; what each one says of a run; its name, once.
 * In their default order and width, the status, the workflow, the start and the duration of a run
 * stay in sight beside the chosen run on a laptop (about 600 px); its ids come after. All of them,
 * with the column of the menus (788 px), fit beside it from 1440 px (793 px, a scroll bar beside
 * the page): the status holds its words but the longest, the workflow a slug of 15 characters.
 */
export const RUN_COLUMNS = helper.columns([
  helper.accessor("status", {
    id: "status",
    size: 150,
    meta: { label: "Statut" },
    // Its word, whole in its tooltip when the column cuts it.
    cell: (info) => (
      <span title={runStatus(info.getValue()).label}>
        <RunStatusLabel status={info.getValue()} />
      </span>
    ),
  }),
  helper.accessor("workflow", {
    id: "workflow",
    size: 144,
    meta: { label: "Workflow" },
    cell: (info) => (
      <span title={info.getValue()} className={MONO}>
        {info.getValue()}
      </span>
    ),
  }),
  helper.accessor("createdAt", {
    id: "createdAt",
    size: 150,
    meta: { label: "Démarré" },
    cell: (info) => <Time value={info.getValue()} />,
  }),
  helper.display({
    id: "duration",
    size: 96,
    meta: { label: "Durée" },
    cell: ({ row }) => (
      <span
        className={cn(MONO, row.original.finishedAt === null && "text-muted-foreground")}
        title={
          row.original.finishedAt === null ? "Jusqu'à maintenant : il n'est pas fini" : undefined
        }
      >
        <Elapsed from={row.original.createdAt} to={row.original.finishedAt} />
      </span>
    ),
  }),
  helper.accessor("id", {
    id: "id",
    size: 128,
    meta: { label: "Id" },
    cell: (info) => (
      <code title={info.getValue()} className={cn(MONO, "text-muted-foreground")}>
        {shortId(info.getValue())}
      </code>
    ),
  }),
  helper.accessor("version", {
    id: "version",
    size: 72,
    meta: { label: "Version" },
    cell: (info) => <span className={cn(MONO, "text-muted-foreground")}>v{info.getValue()}</span>,
  }),
  helper.accessor("finishedAt", {
    id: "finishedAt",
    size: 150,
    meta: { label: "Fini" },
    cell: (info) => <Time value={info.getValue()} />,
  }),
  helper.accessor("wakeAt", {
    id: "wakeAt",
    size: 150,
    meta: { label: "Prochain réveil" },
    cell: (info) => <Time value={info.getValue()} mayBeAhead />,
  }),
]);

export const RUN_COLUMN_IDS: readonly string[] = RUN_COLUMNS.map((column) => column.id!);
export const DEFAULT_HIDDEN: readonly string[] = ["finishedAt", "wakeAt"];
