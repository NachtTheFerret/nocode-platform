import type { IndexedWorkflow, SchemaShape, WorkflowEdit } from "@repo/element-index";
import { Code, Fingerprint, ListOrdered, Lock, LogIn, Pencil, Undo2, Zap } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import type { AddRule, EditRule } from "#src/components/code-rules";
import type { Constrain } from "#src/components/field-constraints";
import { type AddField, type EditField, FieldTable } from "#src/components/field-table";
import type { KnownEvent } from "#src/components/organigram/add-part-menu";
import { OneAtATime } from "#src/components/organigram/one-at-a-time";
import {
  ChoiceSelect,
  InCode,
  SettingField,
  usePendingChoice,
} from "#src/components/organigram/part-settings";
import { MethodPill } from "#src/components/routes";
import { Button } from "#src/components/ui/button";
import { FieldError } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Status } from "#src/components/ui/status";
import { Switch } from "#src/components/ui/switch";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { fileName } from "#src/lib/files";

// The settings of a workflow (maquette V2-workflow-reglages), written in its `@Workflow({ … })`
// or the object `defineWorkflow` is given, as the settings of a part are: the writer changes the
// text where they are, the API formats the file, the editor takes it as typing. Its slug and its
// route are read only: the runs know it by its slug, and the controller of its module serves its
// route.

/** The event that starts a workflow, as the index of the branch knows it. */
export interface StartedBy {
  name: string;
  /** Its file in the branch. */
  path: string;
  fields: readonly string[];
  /** Its schema read field by field, when the index could (G3). */
  schema?: SchemaShape | undefined;
}

/** A workflow edit without its place in the file, which the pane gives. */
type Unplaced<Each> = Each extends unknown ? Omit<Each, "workflow"> : never;
/** Makes an edit of the workflow the tabs show; gives why it could not be made, or nothing. */
export type MakeWorkflowEdit = (edit: Unplaced<WorkflowEdit>) => Promise<string | undefined>;

/** A card of the settings: its title with its icon, then what it holds. */
function Card({
  icon: Icon,
  title,
  aside,
  children,
}: {
  icon: typeof Zap;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
        <Icon aria-hidden className="size-4 text-muted-foreground" />
        <h2 id={id} className="text-sm font-semibold">
          {title}
        </h2>
        {aside}
      </div>
      <div className="flex flex-col gap-4 p-4">{children}</div>
    </section>
  );
}

/** Said beside what the console shows and does not change: a lock, « Lecture seule ». */
function ReadOnlyBadge({ id }: { id?: string }) {
  const { t } = useTranslation("parts");
  return (
    <span id={id} className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Lock aria-hidden className="size-3" />
      {t("workflow.readOnly")}
    </span>
  );
}

/**
 * How each kind of start is said. A kind the console does not write (cron, a table…), or a start
 * written in code that it does not read (`trigger: TRIGGER`), is « another ».
 */
const TRIGGERS = wordsOf(["event", "http", "manual", "unknown"], (kind) =>
  i18n.t(`parts:workflow.triggers.${kind}`),
);

/** Whether a run that fails undoes what its steps did: a switch, shown until the code reads it. */
function RollbackSwitch({
  workflow,
  disabled,
  onEdit,
}: {
  workflow: IndexedWorkflow;
  disabled: boolean;
  onEdit: MakeWorkflowEdit;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const { choice, error, choose } = usePendingChoice(
    workflow.rollbackOnFailure ?? true,
    (rollbackOnFailure) => onEdit({ kind: "workflow-rollback", rollbackOnFailure }),
  );
  if (workflow.asCode?.rollbackOnFailure !== undefined) {
    return <InCode code={workflow.asCode.rollbackOnFailure} then={t("inCode.it")} />;
  }
  return (
    <div className="flex flex-col gap-1" data-invalid={error ? true : undefined}>
      <div className="flex items-start gap-3">
        <Switch
          id={id}
          checked={choice}
          disabled={disabled}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
          onCheckedChange={(checked) => choose(checked)}
        />
        <div className="flex flex-col gap-0.5">
          <label htmlFor={id} className="text-sm font-medium">
            {t("workflow.rollback")}
          </label>
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            {t("workflow.rollbackHint")}
          </p>
        </div>
      </div>
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** A setting the console shows and does not change: a field read only, its lock beside it. */
function ReadOnlyField({ label, value, hint }: { label: string; value: string; hint: ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Input
          id={id}
          value={value}
          readOnly
          aria-describedby={`${id}-badge ${id}-hint`}
          className="max-w-80 font-mono"
        />
        <ReadOnlyBadge id={`${id}-badge`} />
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
    </div>
  );
}

/**
 * The event that starts it, picked among those of its application. Changed, it says which fields
 * of the event the code was written for the new one has not, after one change or several: the
 * code of the workflow that reads them no longer compiles, and only the Code view changes it.
 * Read only when the reader does not read its input as that event's schema (`inputOf` says
 * why): the writer would refuse any change.
 */
function EventChoice({
  workflow,
  started,
  events,
  disabled,
  onEdit,
}: {
  workflow: IndexedWorkflow;
  started: StartedBy | undefined;
  events: readonly KnownEvent[];
  disabled: boolean;
  onEdit: MakeWorkflowEdit;
}) {
  const { t } = useTranslation("parts");
  const { trigger } = workflow;
  // What the last choice that landed lacks of the event the code was written for: said while the
  // code has that choice, not once it is back on another (a draft given up, Ctrl Z in the Code
  // view), and again if it comes back.
  const [lost, setLost] = useState<{ event: string; from: StartedBy; fields: string[] }>();
  if (trigger.type !== "event") return null;
  if (workflow.inputOf !== "event") {
    return (
      <ReadOnlyField
        label={t("choice.event")}
        value={trigger.event ?? trigger.reference?.local ?? ""}
        // True of each reason the reader has, which it does not say.
        hint={t("workflow.eventInCode")}
      />
    );
  }
  // The event as the index names it, which the choice names too.
  const shown = lost !== undefined && trigger.event === lost.event ? lost : undefined;
  return (
    <div className="flex flex-col gap-2">
      <ChoiceSelect
        label={t("choice.event")}
        value={trigger.event ?? trigger.reference?.local}
        options={events.map((event) => event.name)}
        disabled={disabled}
        className="w-80 max-w-full font-mono"
        onChoose={async (name) => {
          const event = events.find((known) => known.name === name);
          if (!event) return t("workflow.unknownEvent");
          // While what a choice lacks is said, the code still reads the event it was written for,
          // not the one it names now: a new choice is weighed against that one.
          const from = shown?.from ?? started;
          const fields = from?.fields.filter((field) => !event.fields.includes(field)) ?? [];
          const why = await onEdit({
            kind: "workflow-event",
            event: { local: event.local, from: event.from },
          });
          // A choice refused leaves the code, and what is said of it, as they were.
          if (why === undefined) {
            setLost(from && fields.length > 0 ? { event: name, from, fields } : undefined);
          }
          return why;
        }}
      />
      {/* Said as it comes: the change it asks for is in the code. */}
      <Status>
        {shown && (
          <p className="rounded-md border border-status-waiting/40 bg-status-waiting/10 px-3 py-2 text-xs">
            <Trans
              t={t}
              count={shown.fields.length}
              i18nKey="workflow.lostFields"
              values={{
                event: shown.event,
                fields: shown.fields.join(", "),
                from: shown.from.name,
              }}
              components={{
                event: <span className="font-mono" />,
                fields: <span className="font-mono" />,
                from: <span className="font-mono" />,
              }}
            />
          </p>
        )}
      </Status>
    </div>
  );
}

/**
 * The settings of a workflow: what starts it (the event, or the route that calls it, read only),
 * its input, whether its runs go one at a time, whether one that fails undoes, its identity. Read
 * only on a protected branch.
 */
export function WorkflowSettings({
  workflow,
  started,
  events,
  engineKnowsTurns,
  locked,
  onEdit,
  onConstrain,
  onField,
  onAddField,
  onRule,
  onAddRule,
  onOpen,
}: {
  workflow: IndexedWorkflow;
  /** The event that starts it, as the index of the branch knows it. */
  started: StartedBy | undefined;
  /** The events of its application, with their fields. */
  events: readonly KnownEvent[];
  /** Whether the engine of the project can have runs go one at a time; undefined until known. */
  engineKnowsTurns?: boolean | undefined;
  /** Nothing is written here now: the file is read only, or a merge is on its way. */
  locked: boolean;
  onEdit: MakeWorkflowEdit;
  /** Writes the constraints of a field of its own input. */
  onConstrain?: Constrain | undefined;
  /** Changes a field of its own input, or adds one. */
  onField?: EditField | undefined;
  onAddField?: AddField | undefined;
  /** Changes a rule in code of its own input, or adds one on all its fields. */
  onRule?: EditRule | undefined;
  onAddRule?: AddRule | undefined;
  /** Opens a file of the branch in the editor. */
  onOpen?: ((path: string) => void) | undefined;
}) {
  const { t } = useTranslation(["parts", "workflows"]);
  const { trigger } = workflow;
  // Its input is the schema of the event that starts it: it changes in the file of that event.
  const fromEvent = workflow.inputOf === "event";
  return (
    // A column in the middle of the pane, however wide: a form is read there, not against an edge.
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <p className="text-xs text-muted-foreground">
        <Code aria-hidden className="mr-1.5 inline size-3.5 align-[-2px]" />
        <Trans
          t={t}
          i18nKey="workflow.form"
          values={{
            form: workflow.form === "define" ? "defineWorkflow(…)" : "@Workflow(…)",
            file: fileName(workflow.path),
          }}
          components={{
            form: <code className="font-mono" />,
            file: <code className="font-mono" />,
          }}
        />
      </p>
      <Card icon={Zap} title={t("trigger.label")}>
        <p className="text-sm">
          <span className="text-xs font-medium text-muted-foreground">
            {t("workflow.startedBy")}
          </span>
          <br />
          {TRIGGERS[trigger.type]}{" "}
          <span className="text-xs text-muted-foreground">
            {trigger.type === "unknown" ? t("workflow.otherKinds") : t("workflow.otherStart")}
          </span>
        </p>
        <EventChoice
          workflow={workflow}
          started={started}
          events={events}
          disabled={locked}
          onEdit={onEdit}
        />
        {trigger.type === "http" && <RouteOf trigger={trigger} />}
      </Card>
      <Card
        icon={LogIn}
        title={t("workflow.input")}
        aside={
          fromEvent ? (
            <>
              <ReadOnlyBadge />
              {started && onOpen && (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  onClick={() => onOpen(started.path)}
                >
                  <Pencil aria-hidden />{" "}
                  <Trans
                    t={t}
                    i18nKey="workflow.change"
                    values={{ name: started.name }}
                    components={{ event: <span className="font-mono" /> }}
                  />
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        {fromEvent ? (
          <EventInput started={started} />
        ) : (
          <>
            {workflow.input ? (
              <FieldTable
                shape={workflow.input}
                label={t("workflow.inputFields")}
                onConstrain={onConstrain}
                onEdit={onField}
                onAdd={onAddField}
                onRule={onRule}
                onAddRule={onAddRule}
                disabled={locked}
              />
            ) : (
              <p className="text-xs text-muted-foreground">{t("workflow.inputInCode")}</p>
            )}
          </>
        )}
      </Card>
      <Card icon={ListOrdered} title={t("workflows:oneAtATime.title")}>
        <OneAtATime
          workflow={workflow}
          eventSchema={started?.schema}
          engineKnows={engineKnowsTurns}
          disabled={locked}
          onChoose={(oneAtATime) => onEdit({ kind: "workflow-one-at-a-time", oneAtATime })}
        />
      </Card>
      <Card icon={Undo2} title={t("workflow.ifFails")}>
        <RollbackSwitch workflow={workflow} disabled={locked} onEdit={onEdit} />
      </Card>
      <Card icon={Fingerprint} title={t("workflow.identity")}>
        <Identity workflow={workflow} disabled={locked} onEdit={onEdit} />
      </Card>
    </div>
  );
}

/**
 * The route that calls an HTTP workflow, read only: in a generated app, `route` only says it to
 * the admin API, and the controller of its module serves it. Both change together, in code.
 */
function RouteOf({ trigger }: { trigger: { method?: string; path?: string } }) {
  const { t } = useTranslation("parts");
  const id = useId();
  const whole = trigger.method !== undefined && trigger.path !== undefined;
  // Read, not a field: its method as a pill of its colour, its path as code (lot 8 of the big test).
  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-badge ${id}-hint`}
      className="flex flex-col gap-1"
    >
      <span id={`${id}-label`} className="text-xs font-medium text-muted-foreground">
        {t("workflow.route")}
      </span>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex min-w-0 items-center gap-2">
          {trigger.method !== undefined && <MethodPill method={trigger.method} />}
          {trigger.path !== undefined && (
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-sm break-all">
              {trigger.path}
            </code>
          )}
        </span>
        <ReadOnlyBadge id={`${id}-badge`} />
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {!whole && `${t("workflow.routePartly")} `}
        {t("workflow.routeHint")}
      </p>
    </div>
  );
}

/** The input of a workflow an event starts: the fields of the event, read only. */
function EventInput({ started }: { started: StartedBy | undefined }) {
  const { t } = useTranslation("parts");
  if (!started) {
    return <p className="text-xs text-muted-foreground">{t("workflow.eventNotIndexed")}</p>;
  }
  return (
    <>
      <p className="text-xs text-muted-foreground">
        <Trans
          t={t}
          i18nKey="workflow.inputFromEvent"
          values={{ name: started.name }}
          components={{ event: <span className="font-mono" /> }}
        />
      </p>
      {started.schema ? (
        <FieldTable shape={started.schema} label={t("workflow.inputFields")} />
      ) : started.fields.length > 0 ? (
        // Names only: the index did not read its schema field by field.
        <div className="overflow-hidden rounded-lg border">
          <table aria-label={t("workflow.inputFields")} className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-1.5 font-medium">
                  {t("workflow.field")}
                </th>
              </tr>
            </thead>
            <tbody>
              {started.fields.map((field) => (
                <tr key={field} className="border-t">
                  <td className="px-3 py-1.5 font-mono text-xs">{field}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("workflow.noField")}</p>
      )}
    </>
  );
}

/**
 * Its slug, read only (the runs and the journal know the workflow by it), and its name: a value
 * typed replaces a constant after its colon, as for a part; a name the code gives as a whole (a
 * shorthand, a spread, a computed key) is said, and left to the Code view.
 */
function Identity({
  workflow,
  disabled,
  onEdit,
}: {
  workflow: IndexedWorkflow;
  disabled: boolean;
  onEdit: MakeWorkflowEdit;
}) {
  const { t } = useTranslation("parts");
  return (
    <>
      {workflow.slug !== undefined ? (
        <ReadOnlyField
          label={t("workflow.slug")}
          value={workflow.slug}
          hint={t("workflow.slugHint")}
        />
      ) : (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t("workflow.slug")}</span>
          <p className="text-xs text-muted-foreground">{t("workflow.slugInCode")}</p>
        </div>
      )}
      {workflow.asCode?.name !== undefined && workflow.inCodeOnly?.includes("name") ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t("workflow.name")}</span>
          <InCode code={workflow.asCode.name} then={t("inCode.it")} />
        </div>
      ) : (
        <SettingField
          label={t("workflow.name")}
          value={workflow.name}
          asCode={workflow.asCode?.name}
          disabled={disabled}
          onCommit={(name) => onEdit({ kind: "workflow-name", name })}
        />
      )}
    </>
  );
}
