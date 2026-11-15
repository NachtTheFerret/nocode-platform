import type { AdminTestAnswer } from "@repo/schemas";
import { useId, useState } from "react";

import { useReadApplicationRoutes } from "#src/api/generated/api";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { exampleOf, type JsonSchema } from "#src/lib/json-schema";
import {
  emitEvent,
  type LocalApi,
  type LocalPlace,
  rememberSent,
  sendRequest,
  startRun,
  TestModeError,
} from "#src/lib/local/test-mode";
import { cn } from "#src/lib/utils";

/** A workflow of Local as the description of its app gives it: what starts it, and where. */
export interface TestWorkflow {
  slug: string;
  name: string;
  api: LocalApi;
  inRequest: boolean;
  trigger: {
    type: string;
    method?: string | undefined;
    path?: string | undefined;
    event?: string | undefined;
  };
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type Method = (typeof METHODS)[number];

/** JSON as typed, or why it is none. */
function parsed(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  if (text.trim() === "") {
    return { ok: true, value: undefined };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    return { ok: false, error: `Ce n'est pas du JSON : ${(error as Error).message}` };
  }
}

const pretty = (value: unknown) => JSON.stringify(value, null, 2) ?? "";

/** The JSON a launch sends, typed in a field of its own. */
function JsonField({
  label,
  description,
  value,
  onChange,
  error,
}: {
  label: string;
  description: string;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  const id = useId();
  return (
    <Field data-invalid={error !== undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <textarea
        id={id}
        value={value}
        spellCheck={false}
        rows={8}
        aria-invalid={error !== undefined}
        aria-describedby={`${id}-description`}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-32 w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-2 font-mono text-xs leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/14"
      />
      <FieldDescription id={`${id}-description`}>{description}</FieldDescription>
      {error !== undefined && <FieldError errors={[{ message: error }]} />}
    </Field>
  );
}

/** What a launch says once sent: a refusal of the project, or what a route answered. */
function Outcome({
  failure,
  answer,
}: {
  failure?: string | undefined;
  answer?: AdminTestAnswer | undefined;
}) {
  if (failure !== undefined) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {failure}
      </p>
    );
  }
  if (!answer) {
    return null;
  }
  let body = answer.body;
  if (answer.contentType?.includes("json")) {
    try {
      body = pretty(JSON.parse(answer.body));
    } catch {
      // Shown as it came.
    }
  }
  return (
    <section aria-label="Réponse de la route" className="flex flex-col gap-1.5 text-sm">
      <p role="status">
        <span
          className={cn(
            "font-medium",
            answer.status < 400 ? "text-status-completed" : "text-destructive",
          )}
        >
          HTTP {answer.status}
        </span>{" "}
        <span className="text-muted-foreground">
          · {answer.ms} ms{answer.truncated ? " · coupée à 1 Mo" : ""}
        </span>
      </p>
      {body !== "" && (
        <pre className="max-h-60 overflow-auto rounded-lg border bg-muted/30 p-2.5 font-mono text-xs leading-relaxed">
          {body}
        </pre>
      )}
    </section>
  );
}

const failureOf = (error: unknown) =>
  error instanceof TestModeError ? error.message : "Le lancement a échoué.";

/** Emits the event that starts the workflow, with the JSON typed. */
function EventLaunch({
  place,
  workflow,
  event,
  lastPayload,
  onLaunched,
}: {
  place: LocalPlace;
  workflow: TestWorkflow;
  event: string;
  lastPayload: unknown;
  onLaunched: () => void;
}) {
  const [text, setText] = useState(() => pretty(lastPayload ?? {}));
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const json = parsed(text);
  const emit = async () => {
    if (!json.ok) return;
    setSending(true);
    setFailure(undefined);
    try {
      const id = await emitEvent(place, workflow.api, event, json.value ?? {});
      rememberSent(place.environmentId, id);
      onLaunched();
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Émet l'événement qui déclenche <code className="font-mono">{workflow.slug}</code>, avec le
        contenu ci-dessous.
      </p>
      <JsonField
        label={`Contenu de ${event}`}
        description={
          lastPayload === undefined
            ? "Le schéma de l'événement le vérifie à l'envoi."
            : `Repris de la dernière émission de ${event}.`
        }
        value={text}
        onChange={setText}
        error={json.ok ? undefined : json.error}
      />
      <div>
        <Button disabled={sending || !json.ok} onClick={() => void emit()}>
          Émettre {event}
        </Button>
      </div>
      <Outcome failure={failure} />
    </div>
  );
}

/** The path of a trigger as OpenAPI writes it: `/orders/:id` → `/orders/{id}`. */
const openApiPath = (path: string) => path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");

/** Sends a request to the route of the workflow, through the admin API of its app. */
function RequestLaunch({
  place,
  workflow,
  onLaunched,
}: {
  place: LocalPlace;
  workflow: TestWorkflow;
  onLaunched: () => void;
}) {
  const id = useId();
  const routes = useReadApplicationRoutes(
    place.projectId,
    place.environmentId,
    workflow.api.applicationId,
    {
      query: { staleTime: 60_000, retry: false },
    },
  );
  const triggerMethod = (workflow.trigger.method ?? "POST").toUpperCase();
  const [method, setMethod] = useState<Method>(
    (METHODS as readonly string[]).includes(triggerMethod) ? (triggerMethod as Method) : "POST",
  );
  const [path, setPath] = useState(workflow.trigger.path ?? "/");
  const route = routes.data?.routes.find(
    (candidate) =>
      candidate.method.toUpperCase() === triggerMethod &&
      candidate.path === openApiPath(workflow.trigger.path ?? ""),
  );
  const example = route?.body?.schema ? exampleOf(route.body.schema as JsonSchema) : undefined;
  // Typed, the body stays; until then, the example of the route as it comes.
  const [typed, setTyped] = useState<string>();
  const text = typed ?? (example === undefined ? "" : pretty(example));
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [answer, setAnswer] = useState<AdminTestAnswer>();
  const json = parsed(text);
  const withBody = method !== "GET" && method !== "DELETE";
  const send = async () => {
    if (withBody && !json.ok) return;
    setSending(true);
    setFailure(undefined);
    setAnswer(undefined);
    try {
      setAnswer(
        await sendRequest(place, workflow.api, {
          method,
          path,
          ...(withBody && json.ok && json.value !== undefined ? { body: json.value } : {}),
        }),
      );
      onLaunched();
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Cette requête déclenche <code className="font-mono">{workflow.slug}</code>, qui répond dans
        la requête.
      </p>
      <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2">
        <Field>
          <FieldLabel htmlFor={`${id}-method`}>Méthode</FieldLabel>
          <Select
            id={`${id}-method`}
            value={method}
            onChange={(event) => setMethod(event.target.value as Method)}
          >
            {METHODS.map((candidate) => (
              <option key={candidate} value={candidate}>
                {candidate}
              </option>
            ))}
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-path`}>Chemin</FieldLabel>
          <Input
            id={`${id}-path`}
            value={path}
            spellCheck={false}
            className="font-mono"
            onChange={(event) => setPath(event.target.value)}
          />
        </Field>
      </div>
      {withBody && (
        <JsonField
          label="Corps (JSON)"
          description={
            example === undefined
              ? "Envoyé tel quel, en JSON."
              : "Un exemple tiré de la documentation OpenAPI de la route."
          }
          value={text}
          onChange={setTyped}
          error={json.ok ? undefined : json.error}
        />
      )}
      <div>
        <Button disabled={sending || (withBody && !json.ok)} onClick={() => void send()}>
          Envoyer la requête
        </Button>
      </div>
      <Outcome failure={failure} answer={answer} />
    </div>
  );
}

/** Starts a run of a workflow no event or route starts here: with the input typed. */
function RunLaunch({
  place,
  workflow,
  onLaunched,
}: {
  place: LocalPlace;
  workflow: TestWorkflow;
  onLaunched: () => void;
}) {
  const [text, setText] = useState("{}");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const json = parsed(text);
  const start = async () => {
    if (!json.ok) return;
    setSending(true);
    setFailure(undefined);
    try {
      await startRun(place, workflow.api, workflow.slug, json.value ?? {});
      onLaunched();
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Lance un run de <code className="font-mono">{workflow.slug}</code> avec cette entrée.
      </p>
      <JsonField
        label="Entrée (JSON)"
        description="Le schéma d'entrée du workflow la vérifie au lancement."
        value={text}
        onChange={setText}
        error={json.ok ? undefined : json.error}
      />
      <div>
        <Button disabled={sending || !json.ok} onClick={() => void start()}>
          Lancer un run
        </Button>
      </div>
      <Outcome failure={failure} />
    </div>
  );
}

/**
 * « Lancer »: a workflow of Local, started as it is in real use: by its event, emitted with the
 * JSON typed; by a request to its route; or, for another trigger, by a run with its input.
 */
export function LaunchTab({
  place,
  workflows,
  chosen,
  onChoose,
  lastPayloadOf,
  onLaunched,
}: {
  place: LocalPlace;
  workflows: TestWorkflow[];
  /** The workflow chosen: kept by the test mode, while the tab of a step is shown. */
  chosen: string | undefined;
  onChoose: (workflow: string) => void;
  /** The payload of the last emission of an event, to start from. */
  lastPayloadOf: (event: string) => unknown;
  onLaunched: () => void;
}) {
  const id = useId();
  const workflow = workflows.find((candidate) => candidate.slug === chosen) ?? workflows[0];
  if (!workflow) {
    return (
      <p className="text-sm text-muted-foreground">
        Aucun workflow à lancer : les applications de Local n'en décrivent aucun, ou ne répondent
        pas.
      </p>
    );
  }
  const event = workflow.trigger.type === "event" ? workflow.trigger.event : undefined;
  return (
    <div className="flex flex-col gap-4">
      <Field>
        <FieldLabel htmlFor={id}>Workflow</FieldLabel>
        <Select
          id={id}
          value={workflow.slug}
          className="font-mono"
          onChange={(change) => onChoose(change.target.value)}
        >
          {workflows.map((candidate) => (
            <option key={candidate.slug} value={candidate.slug}>
              {candidate.slug} · {candidate.api.name}
            </option>
          ))}
        </Select>
      </Field>
      {event !== undefined ? (
        <EventLaunch
          key={workflow.slug}
          place={place}
          workflow={workflow}
          event={event}
          lastPayload={lastPayloadOf(event)}
          onLaunched={onLaunched}
        />
      ) : workflow.trigger.type === "http" ? (
        <RequestLaunch
          key={workflow.slug}
          place={place}
          workflow={workflow}
          onLaunched={onLaunched}
        />
      ) : (
        <RunLaunch key={workflow.slug} place={place} workflow={workflow} onLaunched={onLaunched} />
      )}
    </div>
  );
}
