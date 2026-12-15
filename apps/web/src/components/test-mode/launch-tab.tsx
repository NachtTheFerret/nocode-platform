import { pathParametersOf, type SchemaField } from "@repo/element-index";
import { Ban } from "lucide-react";
import { type ReactNode, type SetStateAction, useId, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import {
  emitTestEvent,
  sendTestRequest,
  setWorkflowEnabled,
  startTestRun,
  useReadApplicationRoutes,
} from "#src/api/generated/api";
import type { TestAnswer } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { routeOf } from "#src/components/routes";
import { useTestAction } from "#src/components/test-mode/use-test-action";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { Textarea } from "#src/components/ui/textarea";
import { i18n } from "#src/i18n/i18n";
import { exampleOf, exampleOfFields, type JsonSchema, typeOf } from "#src/lib/json-schema";
import { rememberSent, type TestedApi, type TestedEnvironment } from "#src/lib/test-mode";
import { cn } from "#src/lib/utils";

/** A workflow of the environment tested, as the description of its app gives it: what starts it. */
export interface TestWorkflow {
  slug: string;
  name: string;
  api: TestedApi;
  inRequest: boolean;
  /** Cut in the environment: it takes no new run. */
  cut: boolean;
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
    return { ok: false, error: notJson(text, error) };
  }
}

/**
 * Why a text is not JSON, in plain words: where `JSON.parse` stopped, which its message says in English
 * and in words of its browser (« Expected property name or '}' in JSON at position 2 », test of
 * 2026-12-13). Only the place is taken from it.
 */
function notJson(text: string, error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const position = /position (\d+)/.exec(message);
  const at = /line (\d+) column (\d+)/.exec(message);
  if (
    /end of (?:JSON )?(?:input|data)/i.test(message) ||
    (position && Number(position[1]) >= text.trimEnd().length)
  ) {
    return i18n.t("testMode:json.cut");
  }
  if (at) {
    return i18n.t("testMode:json.at", { line: at[1], column: at[2] });
  }
  if (position) {
    const before = text.slice(0, Number(position[1]));
    const line = before.split("\n").length;
    const column = before.length - before.lastIndexOf("\n");
    return i18n.t("testMode:json.at", { line, column });
  }
  return i18n.t("testMode:json.quotes");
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
      <Textarea
        id={id}
        value={value}
        spellCheck={false}
        rows={8}
        aria-invalid={error !== undefined}
        aria-describedby={`${id}-description`}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-32 py-2 font-mono text-xs leading-relaxed md:text-xs"
      />
      <FieldDescription id={`${id}-description`}>{description}</FieldDescription>
      {error !== undefined && <FieldError errors={[{ message: error }]} />}
    </Field>
  );
}

/**
 * What a route answered to a request of the test mode. `before`: the request has changed since, so
 * that this one is greyed, still there to read (why a body was refused, while it is corrected).
 */
function RouteAnswer({ answer, before }: { answer: TestAnswer; before: boolean }) {
  const { t } = useTranslation("testMode");
  let body = answer.body;
  if (answer.contentType?.includes("json")) {
    try {
      body = pretty(JSON.parse(answer.body));
    } catch {
      // Shown as it came.
    }
  }
  return (
    <section
      aria-label={before ? t("answer.before") : t("answer.label")}
      className="flex flex-col gap-1.5 text-sm"
    >
      <p role="status">
        <span
          className={cn(
            "font-medium",
            before
              ? "text-muted-foreground"
              : answer.status < 400
                ? "text-status-completed"
                : "text-destructive",
          )}
        >
          HTTP {answer.status}
        </span>{" "}
        <span className="text-muted-foreground">
          · {answer.ms} ms{answer.truncated ? ` · ${t("answer.truncated")}` : ""}
          {before ? ` · ${t("answer.ofBefore")}` : ""}
        </span>
      </p>
      {body !== "" ? (
        <pre
          className={cn(
            "max-h-60 overflow-auto rounded-lg border bg-muted/30 p-2.5 font-mono text-xs leading-relaxed",
            before && "text-muted-foreground",
          )}
        >
          {body}
        </pre>
      ) : (
        <p className="text-muted-foreground">{t("answer.empty")}</p>
      )}
    </section>
  );
}

/**
 * A state kept in `kept` under `key`: what was typed to launch a workflow comes back when it is
 * chosen again. It was lost, the path with its id, at each change of workflow (J40).
 */
function useKept<T>(kept: Map<string, unknown>, key: string, initial: () => T) {
  const [value, setValue] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial()));
  const set = (next: SetStateAction<T>) =>
    setValue((current) => {
      const changed = typeof next === "function" ? (next as (current: T) => T)(current) : next;
      kept.set(key, changed);
      return changed;
    });
  return [value, set] as const;
}

/**
 * Sends the JSON typed: the payload of an event, or the input of a run. Until something is typed,
 * the field shows `start`, as it comes, and says where it comes from.
 */
export function JsonLaunch({
  tested,
  api,
  intro,
  label,
  description,
  start,
  action,
  send,
  onLaunched,
  kept,
  keep,
}: {
  tested: TestedEnvironment;
  /** The API it asks. */
  api: TestedApi;
  /** What was typed for each workflow, and the key of this one's. */
  kept: Map<string, unknown>;
  keep: string;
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
  const { t } = useTranslation("testMode");
  const [typed, setTyped] = useKept<string | undefined>(kept, keep, () => undefined);
  const shown = typed === undefined ? start : undefined;
  const text = typed ?? pretty(shown ? shown.value : {});
  const launch = useTestAction(tested, t("launch.failed"));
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
            void launch.run(api, async () => {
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

/** Emits an event through an API of the environment tested, remembered as sent by this browser. */
export async function emit(
  tested: TestedEnvironment,
  api: TestedApi,
  event: string,
  payload: unknown,
) {
  const { id } = await emitTestEvent(tested.projectId, tested.environmentId, api.applicationId, {
    event,
    payload,
  });
  rememberSent(tested.environmentId, id);
}

/** A parameter of the path of a route, typed in a field of its own (J34). */
function PathParameter({
  name,
  schema,
  value,
  onChange,
  missing,
}: {
  name: string;
  /** Its schema in the OpenAPI document of the route, when it has one. */
  schema: JsonSchema | undefined;
  value: string;
  onChange: (value: string) => void;
  /** A send was asked while it is empty. */
  missing: boolean;
}) {
  const { t } = useTranslation("testMode");
  const id = useId();
  return (
    <Field data-invalid={missing}>
      <FieldLabel htmlFor={id} className="font-mono">
        :{name}
      </FieldLabel>
      <Input
        id={id}
        value={value}
        spellCheck={false}
        autoComplete="off"
        className="font-mono"
        aria-invalid={missing}
        aria-describedby={`${id}-description`}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldDescription id={`${id}-description`}>
        {schema ? t("path.hintTyped", { name, type: typeOf(schema) }) : t("path.hint", { name })}
      </FieldDescription>
      {missing && <FieldError errors={[{ message: t("path.missing", { name }) }]} />}
    </Field>
  );
}

/** Sends a request to the route of the workflow, through the admin API of its app. */
function RequestLaunch({
  tested,
  workflow,
  onLaunched,
  kept,
}: {
  tested: TestedEnvironment;
  workflow: TestWorkflow;
  onLaunched: () => void;
  /** What was typed for each workflow: its method, path, parameters and body come back. */
  kept: Map<string, unknown>;
}) {
  const { t } = useTranslation("testMode");
  const id = useId();
  const keep = `${tested.environmentId}\u0000${workflow.slug}\u0000request`;
  const routes = useReadApplicationRoutes(
    tested.projectId,
    tested.environmentId,
    workflow.api.applicationId,
    {
      query: { staleTime: 60_000, retry: false },
    },
  );
  const triggerMethod = (workflow.trigger.method ?? "POST").toUpperCase();
  const [method, setMethod] = useKept<Method>(kept, `${keep}:method`, () =>
    (METHODS as readonly string[]).includes(triggerMethod) ? (triggerMethod as Method) : "POST",
  );
  const [path, setPath] = useKept(kept, `${keep}:path`, () => workflow.trigger.path ?? "/");
  const route = routeOf(routes.data?.routes, triggerMethod, workflow.trigger.path ?? "");
  // A parameter of the path, a field of its own: typed in the path by hand, sent as it was, it
  // was refused with no word of the path (test of 2026-12-13, J34). Its values are kept by name,
  // so a path changed keeps those it still has.
  const parameters = pathParametersOf(path);
  const [values, setValues] = useKept<Record<string, string>>(kept, `${keep}:values`, () => ({}));
  const [askedValues, setAskedValues] = useState(false);
  const empty = parameters.filter((name) => (values[name] ?? "") === "");
  const sentPath = path
    .split("/")
    .map((segment) => {
      const [name] = pathParametersOf(segment);
      return name === undefined ? segment : encodeURIComponent(values[name] ?? "");
    })
    .join("/");
  const example = route?.body?.schema ? exampleOf(route.body.schema as JsonSchema) : undefined;
  // Typed, the body stays; until then, the example of the route as it comes.
  const [typed, setTyped] = useKept<string | undefined>(kept, `${keep}:body`, () => undefined);
  const text = typed ?? (example === undefined ? "" : pretty(example));
  const request = useTestAction(tested, t("launch.failed"));
  const json = parsed(text);
  const withBody = method !== "GET" && method !== "DELETE";
  // What the request is now, to tell whether the answer shown is its own.
  const asked = `${method} ${sentPath}${withBody ? ` ${text}` : ""}`;
  const [answer, setAnswer] = useState<{ asked: string; is: TestAnswer }>();
  const send = () => {
    if (withBody && !json.ok) return;
    if (empty.length > 0) {
      setAskedValues(true);
      return;
    }
    void request.run(workflow.api, async () => {
      setAnswer(undefined);
      const is = await sendTestRequest(
        tested.projectId,
        tested.environmentId,
        workflow.api.applicationId,
        {
          method,
          path: sentPath,
          ...(withBody && json.ok && json.value !== undefined ? { body: json.value } : {}),
        },
      );
      setAnswer({ asked, is });
      onLaunched();
    });
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {workflow.inRequest ? (
          <Trans
            t={t}
            i18nKey="request.inRequest"
            values={{ workflow: workflow.slug }}
            components={{ code: <code className="font-mono" /> }}
          />
        ) : (
          <Trans
            t={t}
            i18nKey="request.leavesRun"
            values={{ workflow: workflow.slug }}
            components={{ code: <code className="font-mono" /> }}
          />
        )}
      </p>
      <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2">
        <Field>
          <FieldLabel htmlFor={`${id}-method`}>{t("request.method")}</FieldLabel>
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
          <FieldLabel htmlFor={`${id}-path`}>{t("request.path")}</FieldLabel>
          <Input
            id={`${id}-path`}
            value={path}
            spellCheck={false}
            className="font-mono"
            onChange={(event) => setPath(event.target.value)}
          />
        </Field>
      </div>
      {parameters.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
          {parameters.map((name) => (
            <PathParameter
              key={name}
              name={name}
              schema={
                route?.parameters.find(
                  (parameter) => parameter.in === "path" && parameter.name === name,
                )?.schema as JsonSchema | undefined
              }
              value={values[name] ?? ""}
              onChange={(value) => setValues((before) => ({ ...before, [name]: value }))}
              missing={askedValues && empty.includes(name)}
            />
          ))}
        </div>
      )}
      {withBody && (
        <JsonField
          label={t("request.body")}
          description={example === undefined ? t("request.asIs") : t("request.example")}
          value={text}
          onChange={setTyped}
          error={json.ok ? undefined : json.error}
        />
      )}
      <div>
        <Button disabled={request.busy || (withBody && !json.ok)} onClick={send}>
          {t("request.send")}
        </Button>
      </div>
      <FormError message={request.failure} />
      {answer && <RouteAnswer answer={answer.is} before={answer.asked !== asked} />}
    </div>
  );
}

/**
 * That the workflow chosen is cut, and the way to let it go on: an emission shows among the events
 * and starts no run, which nothing explained (test of 2026-12-15, L11).
 */
function CutWorkflow({
  tested,
  workflow,
  onEnabled,
}: {
  tested: TestedEnvironment;
  workflow: TestWorkflow;
  onEnabled: () => void;
}) {
  const { t } = useTranslation("testMode");
  const enable = useTestAction(tested, t("disabled.failed"));
  return (
    <div className="flex flex-col gap-2 rounded-md border px-3 py-2 text-sm">
      <p role="status" className="flex items-start gap-2">
        <Ban aria-hidden className="mt-0.5 size-4 shrink-0 text-status-waiting" />
        <span>
          <Trans
            t={t}
            i18nKey="disabled.hint"
            values={{ workflow: workflow.slug, environment: tested.name }}
            components={{ code: <code className="font-mono" /> }}
          />
        </span>
      </p>
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={enable.busy}
          onClick={() =>
            void enable.run(workflow.api, async () => {
              await setWorkflowEnabled(
                tested.projectId,
                tested.environmentId,
                workflow.api.applicationId,
                encodeURIComponent(workflow.slug),
                { enabled: true },
              );
              onEnabled();
            })
          }
        >
          {t("disabled.enable")}
        </Button>
      </div>
      <FormError message={enable.failure} />
    </div>
  );
}

/**
 * « Lancer »: a workflow of the environment tested, started as it is in real use: by its event, emitted with the
 * JSON typed; by a request to its route; or, for another trigger, by a run with its input.
 */
export function LaunchTab({
  tested,
  workflows,
  chosen,
  onChoose,
  lastPayloadOf,
  onLaunched,
  onEnabled,
  pending = 0,
  kept,
  eventFields,
}: {
  tested: TestedEnvironment;
  workflows: TestWorkflow[];
  /** What was typed to launch each workflow: kept by the test mode while another is chosen. */
  kept: Map<string, unknown>;
  /** The fields of each event, by name, as the index of the branch reads them. */
  eventFields?: ReadonlyMap<string, readonly SchemaField[]> | undefined;
  /** The drafts of the branch the environment runs: it has none of them until they are committed. */
  pending?: number;
  /** The workflow chosen: kept by the test mode, while the tab of a step is shown. */
  chosen: string | undefined;
  onChoose: (workflow: string) => void;
  /** The payload of the last emission of an event, to start from. */
  lastPayloadOf: (event: string) => unknown;
  onLaunched: () => void;
  /** A workflow that was cut was let go on from here. */
  onEnabled: () => void;
}) {
  const { t } = useTranslation(["testMode", "common"]);
  const id = useId();
  const workflow = workflows.find((candidate) => candidate.slug === chosen) ?? workflows[0];
  // A workflow made in the editor is not there until it is committed: said where it is looked for
  // (test of 2026-12-13).
  const uncommitted =
    pending > 0 ? (
      <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
        {t("launch.drafts", { count: pending, environment: tested.name })}
      </p>
    ) : null;
  if (!workflow) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {t("launch.none", { environment: tested.name })}
        </p>
        {uncommitted}
      </div>
    );
  }
  const event = workflow.trigger.type === "event" ? workflow.trigger.event : undefined;
  const lastPayload = event === undefined ? undefined : lastPayloadOf(event);
  const fields = event === undefined ? undefined : eventFields?.get(event);
  const keep = `${tested.environmentId}\u0000${workflow.slug}`;
  return (
    <div className="flex flex-col gap-4">
      {uncommitted}
      <Field>
        <FieldLabel htmlFor={id}>{t("common:words.workflow")}</FieldLabel>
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
      {workflow.cut && (
        <CutWorkflow
          key={workflow.slug}
          tested={tested}
          workflow={workflow}
          onEnabled={onEnabled}
        />
      )}
      {event !== undefined ? (
        <JsonLaunch
          // Keyed by its kind too: a workflow whose trigger changes keeps nothing typed for the other.
          key={`${workflow.slug}:event:${event}`}
          tested={tested}
          api={workflow.api}
          intro={
            <Trans
              t={t}
              i18nKey="emit.intro"
              values={{ workflow: workflow.slug }}
              components={{ code: <code className="font-mono" /> }}
            />
          }
          label={t("emit.payload", { event })}
          description={t("emit.checked")}
          start={
            lastPayload !== undefined
              ? { value: lastPayload, description: t("emit.last", { event }) }
              : fields !== undefined && fields.length > 0
                ? {
                    value: exampleOfFields(fields),
                    description: t("emit.example", { event }),
                  }
                : undefined
          }
          kept={kept}
          keep={`${keep}\u0000event:${event}`}
          action={t("emit.action", { event })}
          send={(payload) => emit(tested, workflow.api, event, payload)}
          onLaunched={onLaunched}
        />
      ) : workflow.trigger.type === "http" ? (
        <RequestLaunch
          key={workflow.slug}
          tested={tested}
          workflow={workflow}
          onLaunched={onLaunched}
          kept={kept}
        />
      ) : (
        <JsonLaunch
          key={`${workflow.slug}:run`}
          tested={tested}
          api={workflow.api}
          intro={
            <Trans
              t={t}
              i18nKey="launch.intro"
              values={{ workflow: workflow.slug }}
              components={{ code: <code className="font-mono" /> }}
            />
          }
          label={t("launch.input")}
          description={t("launch.inputHint")}
          kept={kept}
          keep={`${keep}\u0000run`}
          action={t("launch.run")}
          send={(input) =>
            startTestRun(tested.projectId, tested.environmentId, workflow.api.applicationId, {
              workflow: workflow.slug,
              input,
            })
          }
          onLaunched={onLaunched}
        />
      )}
    </div>
  );
}
