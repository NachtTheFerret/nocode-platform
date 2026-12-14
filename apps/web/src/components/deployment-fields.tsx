import { connectionTestSchema } from "@repo/schemas";
import { AppWindow, Server } from "lucide-react";
import { useId, useRef, useState } from "react";

import { testConnection } from "#src/api/generated/api";
import type { ConnectionResult, TestConnectionBody } from "#src/api/generated/api.schemas";
import { errorMessage } from "#src/components/form";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { InlineCode } from "#src/components/ui/inline-code";
import { Input } from "#src/components/ui/input";
import { Switch } from "#src/components/ui/switch";
import { ofName } from "#src/lib/format";
import { PROBLEM, PROBLEM_SHORT } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** What a form says an environment does with an application, as typed. */
export interface DeploymentDraft {
  deployed: boolean;
  url: string;
}

export const emptyDeployment = (): DeploymentDraft => ({ deployed: true, url: "" });

/** The key the APIs of an environment share (ADR 0022), as typed in its form. */
export interface KeyDraft {
  key: string;
  /** The viewer asked to replace the key the tool keeps: the field of a new one shows. */
  replacing: boolean;
}

export const emptyKey = (): KeyDraft => ({ key: "", replacing: false });

/**
 * What an environment deploys of an application, as saved: its address, and when the key of the
 * environment was given, for an address it goes to.
 */
export interface KeptDeployment {
  url: string;
  keySetAt: string | null;
}

export interface DeploymentApplication {
  id?: string;
  slug: string;
  name: string;
  type: "api" | "web";
}

/** An address as the tool saves it (trailing slash and /admin/v1 gone); as typed when it is none. */
function savedUrl(url: string) {
  const parsed = connectionTestSchema.shape.url.safeParse(url);
  return parsed.success ? parsed.data : url;
}

/**
 * The key a deployment of an API goes with: the one typed for the environment, the one the tool
 * keeps (to the addresses it was given for only, unless the viewer replaces it), or none yet; a
 * web app takes none.
 */
function keyOf(
  application: DeploymentApplication,
  draft: DeploymentDraft,
  kept: KeptDeployment | undefined,
  key: KeyDraft,
): "none" | "typed" | "kept" | "missing" {
  if (application.type === "web") {
    return "none";
  }
  if (key.key.trim() !== "") {
    return "typed";
  }
  return keepsKey(draft, kept) && !key.replacing ? "kept" : "missing";
}

/** The tool keeps the key for the address typed: one it was sealed for. */
function keepsKey(draft: DeploymentDraft, kept: KeptDeployment | undefined) {
  return kept?.keySetAt != null && savedUrl(draft.url) === kept.url;
}

/**
 * Why the environment needs its key typed, for a deployment of an API, said by the field of the
 * key before the server says it; none when the API is not deployed, has a key, or is a web app.
 */
export function missingKey(
  application: DeploymentApplication,
  draft: DeploymentDraft,
  kept: KeptDeployment | undefined,
  key: KeyDraft,
  /** The environment has a key: one that does not go to this address. */
  sealed: boolean,
) {
  if (!draft.deployed || keyOf(application, draft, kept, key) !== "missing") {
    return undefined;
  }
  return sealed && !key.replacing
    ? "Une nouvelle adresse demande la clé à nouveau"
    : "La clé ADMIN_API_KEY du .env des API";
}

/**
 * What a form sends of a deployment, the application named by `reference` (its id, or its
 * identifier in a new project): its address. The key goes with the environment.
 */
export function deploymentInput(reference: string, draft: DeploymentDraft) {
  if (!draft.deployed) {
    return { application: reference, deployed: false as const };
  }
  return { application: reference, deployed: true as const, url: draft.url };
}

/** Whether a change of a deployment makes its test stale: what it tested changed. */
export function retests(before: DeploymentDraft, after: DeploymentDraft) {
  return after.url !== before.url;
}

/**
 * What a connection test said, in words: what answered, or why it did not; a test that could not
 * be made says why, as it is.
 */
export function resultText(result: ConnectionResult | string, slug: string) {
  if (typeof result === "string") {
    return result;
  }
  if (result.state === "up") {
    if (result.http) {
      return `Répond · HTTP ${result.http.status} en ${result.ms} ms`;
    }
    const self =
      result.self === null || result.self === undefined
        ? ""
        : result.self === slug
          ? ` · se présente comme ${result.self}`
          : ` · se présente comme ${result.self}, pas comme ${slug}`;
    return `Répond${self} · révision ${result.revision ?? 0} · ${result.ms} ms`;
  }
  return `Échec · ${PROBLEM[result.state]}${result.message ? ` (${result.message})` : ""}`;
}

/** Whether a test says the address is the one of this application. */
export function resultOk(result: ConnectionResult | string, slug: string) {
  return (
    typeof result !== "string" &&
    result.state === "up" &&
    (result.self === null || result.self === undefined || result.self === slug)
  );
}

/** The same in a few words, in the summary of a form: « répond », « Échec : clé refusée ». */
export function resultShort(result: ConnectionResult | string, slug: string) {
  if (typeof result === "string") {
    return "Échec : test impossible";
  }
  if (result.state !== "up") {
    return `Échec : ${PROBLEM_SHORT[result.state].toLowerCase()}`;
  }
  return resultOk(result, slug) ? "répond" : `Échec : se présente comme ${result.self}`;
}

/** A test of an address: under way, or what it found and when. */
type TestState =
  | { status: "testing" }
  | { status: "done"; result: ConnectionResult | string; at: string };

/**
 * The connection tests of a form, by application: run on demand or before saving, forgotten as
 * soon as what they tested changes (an answer that comes after is dropped).
 */
export function useConnectionTests() {
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const turns = useRef<Record<string, number>>({});
  const run = async (key: string, body: TestConnectionBody) => {
    const turn = (turns.current[key] ?? 0) + 1;
    turns.current[key] = turn;
    setTests((all) => ({ ...all, [key]: { status: "testing" } }));
    let result: ConnectionResult | string;
    try {
      result = await testConnection(body);
    } catch (failure) {
      result = errorMessage(failure as Error);
    }
    if (turns.current[key] === turn) {
      const at = new Date().toISOString();
      setTests((all) => ({ ...all, [key]: { status: "done", result, at } }));
    }
    return result;
  };
  const forget = (key: string) => {
    turns.current[key] = (turns.current[key] ?? 0) + 1;
    setTests((all) => {
      if (!(key in all)) {
        return all;
      }
      const { [key]: _, ...rest } = all;
      return rest;
    });
  };
  return { tests, run, forget };
}

/** « 02/11/2026 », the day a key was sealed. */
const day = (iso: string) =>
  new Intl.DateTimeFormat("fr-FR", { dateStyle: "short" }).format(new Date(iso));

/**
 * The key the APIs of an environment share (ADR 0022), in its form: the one the tool keeps, said
 * without being shown, or the field of a new one. A new address of an API needs it again: the kept
 * key goes only to the addresses it was given for.
 */
export function EnvironmentKeyField({
  value,
  onChange,
  sealedAt,
  moved,
  error,
}: {
  value: KeyDraft;
  onChange: (value: KeyDraft) => void;
  /** When the key the tool keeps was given; null while it keeps none. */
  sealedAt: string | null;
  /** An API is at an address the kept key does not go to: it is asked again. */
  moved: boolean;
  error: string | undefined;
}) {
  const id = useId();
  if (sealedAt !== null && !value.replacing && !moved) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Clé d'administration</span>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-sm">
            Clé enregistrée
            <span className="text-muted-foreground">
              {" "}
              · scellée le {day(sealedAt)} : elle ne se lit plus
            </span>
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Remplacer la clé de l'environnement"
            onClick={() => onChange({ replacing: true, key: "" })}
          >
            Remplacer
          </Button>
        </div>
      </div>
    );
  }
  return (
    <Field data-invalid={error !== undefined}>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={`${id}-key`}>Clé d'administration</FieldLabel>
        {sealedAt !== null && value.replacing && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Annuler : garder la clé enregistrée"
            onClick={() => onChange({ replacing: false, key: "" })}
          >
            Annuler
          </Button>
        )}
      </div>
      <Input
        id={`${id}-key`}
        type="password"
        value={value.key}
        autoComplete="off"
        aria-invalid={error !== undefined}
        aria-describedby={`${id}-key-description${error === undefined ? "" : ` ${id}-key-error`}`}
        onChange={(event) => onChange({ ...value, key: event.target.value })}
      />
      <FieldDescription id={`${id}-key-description`}>
        {moved && !value.replacing ? (
          "Une nouvelle adresse demande la clé à nouveau : la clé enregistrée ne va qu'aux adresses pour lesquelles elle a été donnée."
        ) : (
          <>
            <InlineCode>ADMIN_API_KEY</InlineCode> du <InlineCode>.env</InlineCode> des API, la même
            pour toutes : l'outil la scelle et ne la montre plus.
          </>
        )}
      </FieldDescription>
      {error !== undefined && <FieldError id={`${id}-key-error`} errors={[{ message: error }]} />}
    </Field>
  );
}

/**
 * An application in an environment, in a form: whether the environment deploys it, at which
 * address, and a test of that address before it is saved, with the key of the environment for an
 * API. Its anchor is the identifier of the application.
 */
export function DeploymentFields({
  application,
  environmentName,
  value,
  onChange,
  keyMissing = false,
  test,
  onTest,
  errors,
  browser = false,
  disabled = false,
}: {
  application: DeploymentApplication;
  environmentName: string;
  value: DeploymentDraft;
  onChange: (value: DeploymentDraft) => void;
  /** An API whose test waits for the key of the environment, typed or kept for its address. */
  keyMissing?: boolean;
  test: TestState | undefined;
  onTest: () => void;
  /** What the form refused, by field: `url`. */
  errors: Partial<Record<"url", string>>;
  /**
   * Read by the browser (Local, ADR 0020): an address on this machine, and no key, which stays in
   * the browser; the server of the tool cannot reach it to test it.
   */
  browser?: boolean;
  /** The form is being sent: its switch is off too, which its `<fieldset>` does not reach. */
  disabled?: boolean;
}) {
  const id = useId();
  const Icon = application.type === "web" ? AppWindow : Server;
  const where = environmentName.trim() || "cet environnement";
  const testing = test?.status === "testing";
  const done = test?.status === "done" ? test : undefined;
  return (
    <fieldset
      id={application.slug}
      className="flex scroll-mt-[calc(var(--header-h)+1rem)] flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <legend className="sr-only">{`${application.name} dans ${where}`}</legend>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Icon aria-hidden className="size-4 text-muted-foreground" />
        <span className="font-medium">{application.name}</span>
        <span className="font-mono text-xs text-muted-foreground">
          {application.slug} · {application.type === "web" ? "Web" : "API"}
        </span>
        <label className="ml-auto flex items-center gap-2 text-sm">
          <Switch
            checked={value.deployed}
            disabled={disabled}
            onCheckedChange={(deployed) => onChange({ ...value, deployed })}
          />
          <span>
            <span className="sr-only">{application.name} : </span>
            Déployée dans {where}
          </span>
        </label>
      </div>
      {value.deployed ? (
        <>
          <div className="grid gap-3 @lg/page:grid-cols-2">
            <Field data-invalid={errors.url !== undefined}>
              <FieldLabel htmlFor={`${id}-url`}>Adresse</FieldLabel>
              <Input
                id={`${id}-url`}
                value={value.url}
                inputMode="url"
                autoComplete="off"
                placeholder={
                  browser
                    ? application.type === "web"
                      ? "http://localhost:5173"
                      : "http://localhost:3000"
                    : application.type === "web"
                      ? "https://boutique.example"
                      : "https://api.boutique.example"
                }
                aria-invalid={errors.url !== undefined}
                aria-describedby={
                  [
                    browser ? `${id}-url-description` : "",
                    errors.url === undefined ? "" : `${id}-url-error`,
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                onChange={(event) => onChange({ ...value, url: event.target.value })}
              />
              {browser && (
                <FieldDescription id={`${id}-url-description`}>
                  Où votre machine la sert, comme <code className="font-mono">pnpm dev</code> la
                  lance : ce navigateur la lit à cette adresse.
                </FieldDescription>
              )}
              {errors.url !== undefined && (
                <FieldError id={`${id}-url-error`} errors={[{ message: errors.url }]} />
              )}
            </Field>
          </div>
          {!browser && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Tester la connexion ${ofName(application.name)}`}
                disabled={testing || value.url.trim() === "" || keyMissing}
                onClick={onTest}
              >
                Tester la connexion
              </Button>
              <p
                role="status"
                className={cn(
                  "text-sm",
                  done === undefined
                    ? "text-muted-foreground"
                    : resultOk(done.result, application.slug)
                      ? "text-status-completed"
                      : "text-destructive",
                )}
              >
                {testing
                  ? "Test en cours…"
                  : done !== undefined
                    ? resultText(done.result, application.slug)
                    : keyMissing && value.url.trim() !== ""
                      ? "La clé de l'environnement d'abord"
                      : ""}
              </p>
              {done !== undefined && (
                <span className="text-xs text-muted-foreground">
                  testée <Time value={done.at} />
                </span>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          Non déployée : l'outil n'a pas d'adresse pour elle dans {where}.
        </p>
      )}
    </fieldset>
  );
}

/** Whether the test of a deployment waits for the key of the environment. */
export function waitsForKey(
  application: DeploymentApplication,
  draft: DeploymentDraft,
  kept: KeptDeployment | undefined,
  key: KeyDraft,
) {
  return keyOf(application, draft, kept, key) === "missing";
}

/** What a test of a deployment sends: the key typed, or the kept one by where it is kept. */
export function testBody(
  application: DeploymentApplication,
  draft: DeploymentDraft,
  kept: KeptDeployment | undefined,
  keyDraft: KeyDraft,
  stored?: { projectId: string; environmentId: string },
): TestConnectionBody {
  const key = keyOf(application, draft, kept, keyDraft);
  return {
    type: application.type,
    url: draft.url,
    ...(key === "typed" ? { key: keyDraft.key.trim() } : {}),
    ...(key === "kept" && stored && application.id
      ? { stored: { ...stored, applicationId: application.id } }
      : {}),
  };
}
