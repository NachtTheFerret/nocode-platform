import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useTranslation, Trans } from "react-i18next";

import type {
  ApplicationRoutes,
  ApplicationRoutesRoutesItem,
} from "#src/api/generated/api.schemas";
import { CopyButton } from "#src/components/copy-button";
import { LoadError, Loading, StaleNotice } from "#src/components/load-state";
import { Markdown } from "#src/components/markdown";
import { InlineCode } from "#src/components/ui/inline-code";
import { sentenceLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { filedBy } from "#src/lib/application-groups";
import {
  exampleOf,
  fieldsOf,
  type JsonSchema,
  type SchemaField,
  typeOf,
} from "#src/lib/json-schema";
import { type EnvironmentPlace, workflowLink } from "#src/lib/links";
import { problemOf } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

export type Route = ApplicationRoutesRoutesItem;

/** The colour of a method, as API documentations draw it: read, write, change, delete. */
const METHOD_TONE: Record<string, string> = {
  GET: "text-sky-700 dark:text-sky-400",
  POST: "text-green-800 dark:text-green-400",
  PUT: "text-amber-800 dark:text-amber-400",
  PATCH: "text-amber-800 dark:text-amber-400",
  DELETE: "text-red-700 dark:text-red-400",
};

/** The colour of a method's text; none for a method with no colour of its own (HEAD, OPTIONS). */
export const methodTone = (method: string): string | undefined => METHOD_TONE[method];

/** Where a parameter goes: « dans chemin ». */
const PLACE: Record<string, string> = wordsOf(
  ["path", "query", "header", "cookie"] as const,
  (place) => i18n.t(`routes:in.${place}`),
);

/** What a status says, beside its number. */
const STATUS: Record<string, string> = wordsOf(
  ["200", "201", "204", "400", "401", "403", "404", "409", "422"] as const,
  (status) => i18n.t(`routes:status.${status}`),
);

/** What the generated APIs say of a refusal, in English, as the console says it. */
const SAID: Record<string, string> = wordsOf(
  ["An input that is not valid", "Not Found"] as const,
  (said) => i18n.t(said === "Not Found" ? "routes:status.404" : "routes:invalidInput"),
);

/** A path as the definition writes it (`/orders/:id`), as OpenAPI does (`/orders/{id}`). */
const openApiPath = (path: string) => path.replace(/:([A-Za-z_]\w*)/g, "{$1}");

/** The route that starts a workflow: its method and its path. */
export function routeOf(routes: Route[] | undefined, method: string, path: string) {
  const wanted = openApiPath(path);
  return routes?.find((route) => route.method === method.toUpperCase() && route.path === wanted);
}

/** A call of the route with curl: its required parameters and a body that fits. */
export function curlOf(route: Route, base: string) {
  const parameterValue = (name: string) => {
    const parameter = route.parameters.find((item) => item.name === name);
    return String(exampleOf(parameter?.schema ?? { type: "string" }));
  };
  const path = route.path.replace(/\{([^}]+)\}/g, (_, name: string) =>
    encodeURIComponent(parameterValue(name)),
  );
  const query = route.parameters
    .filter((parameter) => parameter.in === "query" && parameter.required)
    .map((parameter) => `${parameter.name}=${encodeURIComponent(parameterValue(parameter.name))}`)
    .join("&");
  const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const lines = [`curl -X ${route.method} ${quoted(`${base}${path}${query ? `?${query}` : ""}`)}`];
  if (route.body?.schema) {
    lines.push(
      "  -H 'content-type: application/json'",
      `  -d ${quoted(JSON.stringify(exampleOf(route.body.schema as JsonSchema)))}`,
    );
  }
  return lines.join(" \\\n");
}

/** The pill of a method, its colour on a tint of it: where a method stands alone, as a route's. */
const METHOD_PILL: Record<string, string> = {
  GET: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  POST: "bg-green-500/15 text-green-800 dark:text-green-300",
  PUT: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  PATCH: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  DELETE: "bg-red-500/15 text-red-700 dark:text-red-300",
};

export function MethodPill({ method }: { method: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center rounded px-1.5 font-mono text-xs font-semibold",
        METHOD_PILL[method] ?? "bg-muted text-muted-foreground",
      )}
    >
      {method}
    </span>
  );
}

export function MethodBadge({ method }: { method: string }) {
  return (
    <span
      className={cn(
        "inline-block w-14 shrink-0 font-mono text-xs font-semibold",
        METHOD_TONE[method] ?? "text-muted-foreground",
      )}
    >
      {method}
    </span>
  );
}

/** The fields of a body or a response, in a table that scrolls on a phone. */
function Fields({ fields, label }: { fields: SchemaField[]; label: string }) {
  const { t } = useTranslation("routes");
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={label}
      className="overflow-x-auto rounded-lg border outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-scroll=""
    >
      <table className="w-full text-sm">
        <thead className="border-b text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-1.5 font-medium">{t("fields.field")}</th>
            <th className="px-3 py-1.5 font-medium">{t("fields.type")}</th>
            <th className="px-3 py-1.5 font-medium">{t("fields.notes")}</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr key={field.path} className="border-b align-top last:border-0">
              <td className="px-3 py-1.5 font-mono text-xs whitespace-nowrap">
                {field.path}
                {field.required && (
                  <span className="ml-1 font-sans text-destructive" title={t("fields.required")}>
                    *<span className="sr-only"> {t("fields.requiredAside")}</span>
                  </span>
                )}
              </td>
              <td className="px-3 py-1.5 text-xs whitespace-nowrap">{field.type}</td>
              <td className="px-3 py-1.5 text-xs text-muted-foreground">
                {[field.description, ...field.rules].filter(Boolean).join(" · ") || "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What a schema gives: its fields, or its type when it has none. */
function Shape({ schema, label }: { schema: JsonSchema; label: string }) {
  const fields = fieldsOf(schema);
  if (fields.length > 0) {
    return <Fields fields={fields} label={label} />;
  }
  return <p className="text-sm text-muted-foreground">{typeOf(schema)}</p>;
}

/**
 * How to call a route: its documentation, its parameters, the fields of its body, what it answers,
 * and a call with curl at the address of the environment. The workflow it starts, when one does.
 */
export function RouteDoc({
  route,
  base,
  workflow,
  place,
  described = true,
}: {
  route: Route;
  /** The address of the API in the environment. */
  base: string;
  /** The slug of the workflow it starts. */
  workflow?: string | undefined;
  place: EnvironmentPlace;
  /** Its documentation shown: not where the one of its workflow, the same, is already. */
  described?: boolean;
}) {
  const { t } = useTranslation("routes");
  const id = `${route.method}-${route.path}`.replace(/[^\w-]/g, "-");
  const called = `${route.method} ${route.path}`;
  const curl = curlOf(route, base);
  return (
    <div className="flex flex-col gap-4">
      {described && route.description && <Markdown source={route.description} level={4} />}
      {workflow && (
        <p className="text-sm">
          <Trans
            t={t}
            i18nKey="starts"
            values={{ workflow }}
            components={{
              to: (
                <Link
                  {...workflowLink(place, workflow)}
                  className={cn("hit-area font-mono text-[0.8rem]", sentenceLink)}
                />
              ),
            }}
          />
        </p>
      )}
      {route.parameters.length > 0 && (
        <section aria-labelledby={`${id}-parameters`} className="flex flex-col gap-2">
          <h3 id={`${id}-parameters`} className="text-sm font-semibold">
            {t("parameters")}
          </h3>
          <Fields
            label={t("parametersOf", { route: called })}
            fields={route.parameters.map((parameter) => ({
              path: parameter.name,
              type: parameter.schema ? typeOf(parameter.schema as JsonSchema) : t("type.text"),
              required: parameter.required,
              description: [PLACE[parameter.in] ?? null, parameter.description]
                .filter(Boolean)
                .join(" · "),
              rules: [],
            }))}
          />
        </section>
      )}
      {route.body?.schema && (
        <section aria-labelledby={`${id}-body`} className="flex flex-col gap-2">
          <h3 id={`${id}-body`} className="text-sm font-semibold">
            {t(route.body.required ? "body" : "bodyOptional")}
          </h3>
          <Shape schema={route.body.schema as JsonSchema} label={t("bodyOf", { route: called })} />
        </section>
      )}
      {route.responses.length > 0 && (
        <section aria-labelledby={`${id}-responses`} className="flex flex-col gap-2">
          <h3 id={`${id}-responses`} className="text-sm font-semibold">
            {t("responses")}
          </h3>
          <ul className="flex flex-col gap-3">
            {route.responses.map((response) => (
              <li key={response.status} className="flex flex-col gap-1.5">
                <p className="text-sm">
                  <span
                    className={cn(
                      "font-mono font-semibold",
                      response.status.startsWith("2")
                        ? "text-status-completed"
                        : "text-status-failed",
                    )}
                  >
                    {response.status}
                  </span>{" "}
                  {response.description
                    ? (SAID[response.description] ?? response.description)
                    : (STATUS[response.status] ?? "")}
                </p>
                {response.schema && (
                  <Shape
                    schema={response.schema as JsonSchema}
                    label={t("responseOf", { status: response.status, route: called })}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby={`${id}-example`} className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 id={`${id}-example`} className="text-sm font-semibold">
            {t("example.title")}
          </h3>
          <CopyButton value={curl} label={t("copyCall", { route: called })} />
        </div>
        <pre
          tabIndex={0}
          aria-label={t("callOf", { route: called })}
          className="overflow-x-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-scroll=""
        >
          {curl}
        </pre>
      </section>
    </div>
  );
}

/** The read of the routes of an API, as the page of the API holds it. */
export interface RoutesRead {
  data: ApplicationRoutes | undefined;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}

/**
 * The routes of an API, read from its OpenAPI by its page: each opens on how to call it. The data
 * first: a read again that fails keeps them, said stale.
 */
export function RoutesSection({
  routes,
  base,
  workflowOf,
  place,
}: {
  routes: RoutesRead;
  base: string;
  /** The workflow a route starts, by its method and path. */
  workflowOf: (route: Route) => string | undefined;
  place: EnvironmentPlace;
}) {
  const { t } = useTranslation("routes");
  return (
    <section aria-labelledby="its-routes" className="flex flex-col gap-2">
      {/* The tab says it: the heading is for a screen reader, which lists them. */}
      <h2 id="its-routes" className="sr-only">
        {t("title")}
      </h2>
      {routes.data ? (
        <>
          <StaleNotice query={routes}>{t("stale")}</StaleNotice>
          <RouteList
            routes={routes.data.routes}
            base={base}
            workflowOf={workflowOf}
            place={place}
          />
        </>
      ) : routes.isError ? (
        problemOf(routes.error) === "outdated" ? (
          <p className="text-sm text-muted-foreground">
            <Trans t={t} i18nKey="outdated" components={{ code: <InlineCode /> }} />
          </p>
        ) : (
          <LoadError onRetry={routes.refetch}>{t("unread")}</LoadError>
        )
      ) : (
        <Loading>{t("loading")}</Loading>
      )}
    </section>
  );
}

/**
 * The routes of the project by the module their workflow is filed in, the root first, then those
 * of the admin API every generated API serves, apart and marked « système » (ADR 0022): each opens
 * on its doc.
 */
function RouteList({
  routes,
  base,
  workflowOf,
  place,
}: {
  routes: Route[];
  base: string;
  workflowOf: (route: Route) => string | undefined;
  place: EnvironmentPlace;
}) {
  const { t } = useTranslation("routes");
  const own = routes.filter((route) => !route.system);
  const system = routes.filter((route) => route.system);
  const items = (filed: Route[], label?: string) => (
    <RouteItems routes={filed} label={label} base={base} workflowOf={workflowOf} place={place} />
  );
  return (
    <div className="flex flex-col gap-4">
      {own.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {system.length === 0 ? t("none") : t("noneOfProject")}
        </p>
      )}
      {filedBy(own, (route) => route.module).map(({ key: module, items: filed }, _, all) => (
        <div key={module ?? ""} className="flex flex-col gap-1.5">
          {(all.length > 1 || module !== null || system.length > 0) && (
            <h3 className="font-mono text-xs text-muted-foreground">{module ?? t("root")}</h3>
          )}
          {items(filed)}
        </div>
      ))}
      {system.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="font-mono text-xs text-muted-foreground">{t("system")}</h3>
          <p className="text-xs text-muted-foreground">{t("systemHint")}</p>
          {items(system, t("systemRoutes"))}
        </div>
      )}
    </div>
  );
}

/** A list of routes, each opening on how to call it. */
function RouteItems({
  routes,
  label,
  base,
  workflowOf,
  place,
}: {
  routes: Route[];
  label?: string | undefined;
  base: string;
  workflowOf: (route: Route) => string | undefined;
  place: EnvironmentPlace;
}) {
  return (
    <ul aria-label={label} className="flex flex-col divide-y rounded-xl border">
      {routes.map((route) => (
        <li key={`${route.method} ${route.path}`}>
          <details className="group">
            <summary className="flex list-none items-center gap-2 px-3 py-2 text-sm outline-none hover:bg-row-hover focus-visible:inset-ring-2 focus-visible:inset-ring-ring pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
              <ChevronRight
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground transition-transform duration-base group-open:rotate-90"
              />
              <MethodBadge method={route.method} />
              <span className="min-w-0 font-mono text-[0.8rem] wrap-anywhere">{route.path}</span>
              {route.summary && (
                <span
                  className="ml-auto truncate text-xs text-muted-foreground"
                  title={route.summary}
                >
                  {route.summary}
                </span>
              )}
            </summary>
            <div className="border-t px-3 py-3">
              <RouteDoc route={route} base={base} workflow={workflowOf(route)} place={place} />
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}
