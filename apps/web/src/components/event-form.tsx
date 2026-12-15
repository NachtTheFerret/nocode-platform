import { Tabs } from "@base-ui/react/tabs";
import type { IndexedEvent } from "@repo/element-index";
import { Package, Server, Workflow } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Application } from "#src/api/generated/api.schemas";
import type { AddRule, EditRule } from "#src/components/code-rules";
import type { Constrain } from "#src/components/field-constraints";
import { type AddField, type EditField, FieldTable } from "#src/components/field-table";
import { TabList } from "#src/components/ui/page-tabs";
import { i18n } from "#src/i18n/i18n";

// The form of an event (maquette V3-evenement-table): its description, its payload in the field
// table of G3, whose constraints change in their popover, and the workflows of the branch that emit
// it, start on it or wait for it, by application. Its fields are added, renamed, typed and taken
// off in their table.

/** A workflow of the index of the branch, as much as the links of an event need. */
export interface LinkedWorkflow {
  path: string;
  slug?: string | undefined;
  trigger: { type: string; event?: string | undefined };
  /** What its code emits and waits for. */
  emits: readonly string[];
  waits: readonly string[];
}

type Relation = "emits" | "listens" | "waits";

const RELATIONS: readonly {
  value: Relation;
  label: string;
  links: (workflow: LinkedWorkflow, event: string) => boolean;
}[] = [
  {
    value: "emits",
    get label() {
      return i18n.t("fields:event.emittedBy");
    },
    links: (workflow, event) => workflow.emits.includes(event),
  },
  {
    value: "listens",
    get label() {
      return i18n.t("fields:event.startedBy");
    },
    links: (workflow, event) =>
      workflow.trigger.type === "event" && workflow.trigger.event === event,
  },
  {
    value: "waits",
    get label() {
      return i18n.t("fields:event.awaitedBy");
    },
    links: (workflow, event) => workflow.waits.includes(event),
  },
];

/** The workflows of one application, or of one package. */
interface Group {
  folder: string;
  name: string;
  app: boolean;
  workflows: LinkedWorkflow[];
}

/**
 * The workflows by the folder their code is in, `apps/api` named as the application of that slug
 * (« API principale »), a folder no application has by its path.
 */
function groupsOf(workflows: readonly LinkedWorkflow[], applications: readonly Application[]) {
  const groups = new Map<string, Group>();
  for (const workflow of workflows) {
    const [, root = "", slug = ""] = /^(apps|packages)\/([^/]+)\//.exec(workflow.path) ?? [];
    const folder = root ? `${root}/${slug}` : "";
    const app = root === "apps";
    const group = groups.get(folder) ?? {
      folder,
      name:
        (app && applications.find((application) => application.slug === slug)?.name) ||
        folder ||
        i18n.t("fields:event.root"),
      app,
      workflows: [],
    };
    group.workflows.push(workflow);
    groups.set(folder, group);
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      workflows: group.workflows.toSorted((a, b) =>
        (a.slug ?? a.path).localeCompare(b.slug ?? b.path),
      ),
    }))
    .toSorted((a, b) => Number(b.app) - Number(a.app) || a.name.localeCompare(b.name));
}

function Linked({
  groups,
  onOpen,
}: {
  groups: readonly Group[];
  onOpen?: ((path: string) => void) | undefined;
}) {
  const { t } = useTranslation("fields");
  if (groups.length === 0) {
    return <p className="px-4 py-3 text-sm text-muted-foreground">{t("event.noWorkflow")}</p>;
  }
  return (
    <div className="flex flex-col gap-3 px-4 py-3">
      {groups.map((group) => {
        const Icon = group.app ? Server : Package;
        return (
          <section key={group.folder} aria-label={group.name} className="flex flex-col gap-1">
            <h3 className="flex items-center gap-1.5 text-xs font-medium">
              <Icon aria-hidden className="size-3.5 text-muted-foreground" />
              {group.name}
              <span className="font-mono text-muted-foreground">{group.workflows.length}</span>
            </h3>
            <ul className="flex flex-col">
              {group.workflows.map((workflow) => {
                const label = (
                  <>
                    <Workflow aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="shrink-0 font-mono text-sm font-semibold">
                      {workflow.slug ?? t("event.noSlug")}
                    </span>
                    <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                      {workflow.path}
                    </span>
                  </>
                );
                return (
                  <li key={workflow.path}>
                    {onOpen ? (
                      <button
                        type="button"
                        title={t("event.open", { path: workflow.path })}
                        onClick={() => onOpen(workflow.path)}
                        className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {label}
                      </button>
                    ) : (
                      <span className="flex min-w-0 items-center gap-2 px-1.5 py-1">{label}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** The form of an event: its description, its payload, the workflows it links. */
export function EventForm({
  event,
  workflows,
  applications,
  onOpen,
  onConstrain,
  onField,
  onAddField,
  onRule,
  onAddRule,
  locked = false,
}: {
  event: IndexedEvent;
  /** The workflows of the index of the branch. */
  workflows: readonly LinkedWorkflow[];
  applications: readonly Application[];
  /** Opens a file of the branch in the editor. */
  onOpen?: ((path: string) => void) | undefined;
  /** Writes the constraints of a field of its payload; read only without. */
  onConstrain?: Constrain | undefined;
  /** Changes a field of its payload, or adds one; read only without. */
  onField?: EditField | undefined;
  onAddField?: AddField | undefined;
  /** Changes a rule in code of its payload, or adds one on all its fields; read only without. */
  onRule?: EditRule | undefined;
  onAddRule?: AddRule | undefined;
  /** Nothing is written now: the file is read only, or a merge is on its way. */
  locked?: boolean;
}) {
  const { t } = useTranslation("fields");
  const payloadId = useId();
  const [relation, setRelation] = useState<Relation>("emits");
  const { name } = event;
  const linked =
    name === undefined
      ? undefined
      : RELATIONS.map((each) => ({
          value: each.value,
          label: each.label,
          groups: groupsOf(
            workflows.filter((workflow) => each.links(workflow, name)),
            applications,
          ),
        }));
  return (
    // A column in the middle of the pane, as the settings of a workflow.
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">
            {t("event.description")}
          </span>
          <p className="text-sm">
            {event.description ?? (
              <span className="text-muted-foreground">{t("event.noDescription")}</span>
            )}
          </p>
        </div>
        <section aria-labelledby={payloadId} className="flex flex-col gap-2">
          <h2 id={payloadId} className="text-sm font-semibold">
            {t("event.payload")}
          </h2>
          {event.schema ? (
            <FieldTable
              shape={event.schema}
              label={t("event.payload")}
              onConstrain={onConstrain}
              onEdit={onField}
              onAdd={onAddField}
              onRule={onRule}
              onAddRule={onAddRule}
              disabled={locked}
            />
          ) : (
            // Not a `z.object` of plain properties: what it holds reads in its code.
            <p className="text-xs text-muted-foreground">{t("event.inCode")}</p>
          )}
        </section>
      </div>
      {linked && (
        <section
          aria-label={t("event.workflowsOf", { name })}
          className="rounded-xl border bg-card"
        >
          <Tabs.Root value={relation} onValueChange={(next: Relation) => setRelation(next)}>
            <TabList
              label={t("event.relationsOf", { name })}
              tabs={linked.map(({ value, label, groups }) => ({
                value,
                label,
                count: groups.reduce((sum, group) => sum + group.workflows.length, 0),
              }))}
              className="px-2"
            />
            {linked.map(({ value, groups }) => (
              <Tabs.Panel key={value} value={value} className="outline-none">
                <Linked groups={groups} onOpen={onOpen} />
              </Tabs.Panel>
            ))}
          </Tabs.Root>
        </section>
      )}
    </div>
  );
}
