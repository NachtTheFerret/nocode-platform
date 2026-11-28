import type { IndexedWorkflow } from "@repo/element-index";
import { Code, ExternalLink, Fingerprint, LogIn, Undo2, Zap } from "lucide-react";
import { type ReactNode, useId } from "react";

import type { KnownEvent } from "#src/components/organigram/add-part-dialog";
import {
  ChoiceSelect,
  type MakeEdit,
  SettingField,
  usePendingChoice,
} from "#src/components/organigram/part-settings";
import { METHODS } from "#src/components/organigram/part-values";
import { Button } from "#src/components/ui/button";
import { FieldError } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Switch } from "#src/components/ui/switch";

// The settings of a workflow (maquette V2-workflow-reglages), written in its `@Workflow({ … })`
// or the object `defineWorkflow` is given, as the settings of a part are: the writer changes the
// text where they are, the API formats the file, the editor takes it as typing.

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
      <div className="flex items-center gap-2 border-b px-4 py-2.5">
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

/** Said of a setting written in code: the code view changes it. */
function InCode({ code }: { code: string }) {
  return (
    <p className="text-xs text-muted-foreground">
      Écrit en code : <code className="font-mono break-all">{code}</code>. Modifiez-le dans la vue
      Code.
    </p>
  );
}

const TRIGGERS = {
  event: "Un événement",
  http: "Une requête HTTP",
  manual: "À la main",
  unknown: "Écrit en code",
} as const;

/** Whether a run that fails undoes what its steps did: a switch, shown until the code reads it. */
function RollbackSwitch({
  workflow,
  index,
  disabled,
  onEdit,
}: {
  workflow: IndexedWorkflow;
  index: number;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const id = useId();
  const undoes = workflow.rollbackOnFailure ?? true;
  const { choice, error, choose } = usePendingChoice<"yes" | "no">(undoes ? "yes" : "no", (next) =>
    onEdit({ kind: "workflow-rollback", workflow: index, rollbackOnFailure: next === "yes" }),
  );
  if (workflow.asCode?.rollbackOnFailure !== undefined) {
    return <InCode code={workflow.asCode.rollbackOnFailure} />;
  }
  return (
    <div className="flex flex-col gap-1" data-invalid={error ? true : undefined}>
      <div className="flex items-start gap-3">
        <Switch
          id={id}
          checked={choice === "yes"}
          disabled={disabled}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
          onCheckedChange={(checked) => choose(checked ? "yes" : "no")}
        />
        <div className="flex flex-col gap-0.5">
          <label htmlFor={id} className="text-sm font-medium">
            Défaire ce qui a été fait si le run échoue
          </label>
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            Chaque étape terminée lance son « Pour défaire », de la dernière à la première.
          </p>
        </div>
      </div>
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/**
 * The settings of a workflow: what starts it (the event, or the method and the path of its route),
 * its input, whether a run that fails undoes, its identity. Read only on a protected branch.
 */
export function WorkflowSettings({
  workflow,
  index,
  events,
  readOnly,
  onEdit,
  onOpen,
}: {
  workflow: IndexedWorkflow;
  /** Its place among the workflows of its file, which its edits name it by. */
  index: number;
  /** The events of its application, with their fields and their files. */
  events: readonly KnownEvent[];
  /** Why the file is read only here. */
  readOnly: string | undefined;
  onEdit: MakeEdit;
  /** Opens a file of the branch in the editor. */
  onOpen?: ((path: string) => void) | undefined;
}) {
  const disabled = readOnly !== undefined;
  const { trigger } = workflow;
  const started =
    trigger.type === "event"
      ? events.find(
          (event) =>
            (trigger.event !== undefined && event.name === trigger.event) ||
            (trigger.reference !== undefined &&
              event.local === trigger.reference.local &&
              (trigger.reference.from === undefined || event.from === trigger.reference.from)),
        )
      : undefined;
  return (
    <div className="flex max-w-3xl flex-col gap-4 p-4">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Code aria-hidden className="size-3.5" />
        Ces réglages s'écrivent dans <code className="font-mono">@Workflow(…)</code> ou{" "}
        <code className="font-mono">defineWorkflow(…)</code>.
      </p>
      {readOnly !== undefined && (
        <p className="text-xs text-muted-foreground">Lecture seule : {readOnly}.</p>
      )}
      <Card icon={Zap} title="Déclencheur">
        <p className="text-sm">
          <span className="text-xs font-medium text-muted-foreground">Lancé par</span>
          <br />
          {TRIGGERS[trigger.type]}{" "}
          <span className="text-xs text-muted-foreground">
            (une autre sorte de départ s'écrit dans la vue Code)
          </span>
        </p>
        {trigger.type === "event" && (
          <ChoiceSelect
            label="Événement"
            value={started?.name ?? trigger.event ?? trigger.reference?.local}
            options={events.map((event) => event.name)}
            disabled={disabled}
            className="w-80 max-w-full font-mono"
            onChoose={(name) => {
              const event = events.find((known) => known.name === name);
              if (!event) return Promise.resolve("Cet événement n'est pas dans l'application.");
              return onEdit({
                kind: "workflow-event",
                workflow: index,
                event: { local: event.local, from: event.from },
              });
            }}
          />
        )}
        {trigger.type === "http" && (
          <div className="flex flex-wrap items-start gap-3">
            <ChoiceSelect
              label="Méthode"
              value={trigger.method}
              options={METHODS}
              disabled={disabled}
              className="w-32"
              onChoose={(method) => onEdit({ kind: "workflow-route", workflow: index, method })}
            />
            <div className="min-w-60 flex-1">
              <SettingField
                label="Chemin"
                value={trigger.path}
                placeholder="/orders"
                mono
                hint="Il commence par / : /orders/:id."
                disabled={disabled}
                onCommit={(path) => onEdit({ kind: "workflow-route", workflow: index, path })}
              />
            </div>
          </div>
        )}
      </Card>
      <Card
        icon={LogIn}
        title="Entrée"
        aside={
          started?.path !== undefined && onOpen ? (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              onClick={() => onOpen(started.path as string)}
            >
              <ExternalLink aria-hidden /> Ouvrir <span className="font-mono">{started.name}</span>
            </Button>
          ) : undefined
        }
      >
        {trigger.type === "event" ? (
          started ? (
            <>
              <p className="text-xs text-muted-foreground">
                Lecture seule : l'entrée vient de l'événement{" "}
                <span className="font-mono">{started.name}</span> ; ses champs se changent dans son
                fichier.
              </p>
              {started.fields.length > 0 ? (
                <ul aria-label="Champs de l'entrée" className="flex flex-wrap gap-1.5">
                  {started.fields.map((field) => (
                    <li key={field} className="rounded border bg-muted px-1.5 font-mono text-xs">
                      {field}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">Ses champs ne sont pas lus.</p>
              )}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              L'événement qui le lance n'est pas dans l'index de la branche.
            </p>
          )
        ) : (
          <p className="text-xs text-muted-foreground">
            Son entrée se modifie dans la vue Code pour l'instant.
          </p>
        )}
      </Card>
      <Card icon={Undo2} title="Si le run échoue">
        <RollbackSwitch workflow={workflow} index={index} disabled={disabled} onEdit={onEdit} />
      </Card>
      <Card icon={Fingerprint} title="Identité">
        <Identity workflow={workflow} index={index} disabled={disabled} onEdit={onEdit} />
      </Card>
    </div>
  );
}

/** Its slug, read only (the runs and the journal know the workflow by it), and its name. */
function Identity({
  workflow,
  index,
  disabled,
  onEdit,
}: {
  workflow: IndexedWorkflow;
  index: number;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const id = useId();
  return (
    <>
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
          Slug
        </label>
        <Input
          id={id}
          value={workflow.slug ?? ""}
          readOnly
          aria-describedby={`${id}-hint`}
          className="max-w-80 font-mono"
        />
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          Lecture seule : les runs en cours et le journal connaissent le workflow par lui.
        </p>
      </div>
      <SettingField
        label="Nom"
        value={workflow.name}
        asCode={workflow.asCode?.name}
        disabled={disabled}
        onCommit={(name) => onEdit({ kind: "workflow-name", workflow: index, name })}
      />
    </>
  );
}
