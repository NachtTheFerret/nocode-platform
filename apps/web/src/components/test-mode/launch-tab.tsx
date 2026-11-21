import type { AdminTestAnswer } from "@repo/schemas";
import { type ReactNode, useId, useState } from "react";

import { useReadApplicationRoutes } from "#src/api/generated/api";
import { FormError } from "#src/components/form";
import { routeOf } from "#src/components/routes";
import { useLocalAction } from "#src/components/test-mode/use-local-action";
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

/** What a route answered to a request of the test mode. */
function RouteAnswer({ answer }: { answer: AdminTestAnswer }) {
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

/** What a launch says of a failure the project did not explain. */
const LAUNCH_FAILED = "Le lancement a échoué.";

/**
 * Sends the JSON typed: the payload of an event, or the input of a run. Until something is typed,
 * the field shows `start`, as it comes, and says where it comes from.
 */
function JsonLaunch({
  intro,
  label,
  description,
  start,
  action,
  send,
  onLaunched,
}: {
  /** What the launch does, above its field. */
  intro: ReactNode;
  label: string;
  /** What the field says of what is typed in it. */
  description: string;
  /** The JSON to start from, and what the field says while it shows it; `{}` without one. */
  start?: { value: unknown; description: string } | undefined;
  /** The name of its button. */
  action: string;
  send: (value: unknown) => Promise<unknown>;
  onLaunched: () => void;
}) {
  const [typed, setTyped] = useState<string>();
  const shown = typed === undefined ? start : undefined;
  const text = typed ?? pretty(shown ? shown.value : {});
  const launch = useLocalAction(LAUNCH_FAILED);
  const json = parsed(text);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{intro}</p>
      <JsonField
        label={label}
        description={shown ? shown.description : description}
        value={text}
        onChange={setTyped}
        error={json.ok ? undefined : json.error}
      />
      <div>
        <Button
          disabled={launch.busy || !json.ok}
          onClick={() => {
            if (!json.ok) return;
            void launch.run(async () => {
              // What the field holds, null included; an empty field sends `{}`.
              await send(json.value === undefined ? {} : json.value);
              onLaunched();
            });
          }}
        >
          {action}
        </Button>
      </div>
      <FormError message={launch.failure} />
    </div>
  );
}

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
  const route = routeOf(routes.data?.routes, triggerMethod, workflow.trigger.path ?? "");
  const example = route?.body?.schema ? exampleOf(route.body.schema as JsonSchema) : undefined;
  // Typed, the body stays; until then, the example of the route as it comes.
  const [typed, setTyped] = useState<string>();
  const text = typed ?? (example === undefined ? "" : pretty(example));
  const request = useLocalAction(LAUNCH_FAILED);
  const [answer, setAnswer] = useState<AdminTestAnswer>();
  const json = parsed(text);
  const withBody = method !== "GET" && method !== "DELETE";
  const send = () => {
    if (withBody && !json.ok) return;
    void request.run(async () => {
      setAnswer(undefined);
      setAnswer(
        await sendRequest(place, workflow.api, {
          method,
          path,
          ...(withBody && json.ok && json.value !== undefined ? { body: json.value } : {}),
        }),
      );
      onLaunched();
    });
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
        <Button disabled={request.busy || (withBody && !json.ok)} onClick={send}>
          Envoyer la requête
        </Button>
      </div>
      <FormError message={request.failure} />
      {answer && <RouteAnswer answer={answer} />}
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
  const lastPayload = event === undefined ? undefined : lastPayloadOf(event);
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
        <JsonLaunch
          // Keyed by its kind too: a workflow whose trigger changes keeps nothing typed for the other.
          key={`${workflow.slug}:event:${event}`}
          intro={
            <>
              Émet l'événement qui déclenche <code className="font-mono">{workflow.slug}</code>,
              avec le contenu ci-dessous.
            </>
          }
          label={`Contenu de ${event}`}
          description="Le schéma de l'événement le vérifie à l'envoi."
          start={
            lastPayload === undefined
              ? undefined
              : { value: lastPayload, description: `Repris de la dernière émission de ${event}.` }
          }
          action={`Émettre ${event}`}
          send={async (payload) => {
            rememberSent(place.environmentId, await emitEvent(place, workflow.api, event, payload));
          }}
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
        <JsonLaunch
          key={`${workflow.slug}:run`}
          intro={
            <>
              Lance un run de <code className="font-mono">{workflow.slug}</code> avec cette entrée.
            </>
          }
          label="Entrée (JSON)"
          description="Le schéma d'entrée du workflow la vérifie au lancement."
          action="Lancer un run"
          send={(input) => startRun(place, workflow.api, workflow.slug, input)}
          onLaunched={onLaunched}
        />
      )}
    </div>
  );
}
