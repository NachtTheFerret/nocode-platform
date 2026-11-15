import { Switch } from "@base-ui/react/switch";
import { connectionTestSchema } from "@repo/schemas";
import { AppWindow, Server } from "lucide-react";
import { useId, useRef, useState } from "react";

import { testConnection } from "#src/api/generated/api";
import type { ConnectionResult, TestConnectionBody } from "#src/api/generated/api.schemas";
import { errorMessage } from "#src/components/form";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { ofName } from "#src/lib/format";
import { PROBLEM, PROBLEM_SHORT } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** What a form says an environment does with an application, as typed. */
export interface DeploymentDraft {
  deployed: boolean;
  url: string;
  key: string;
  /** The viewer asked to replace the key the tool keeps: the field of a new one shows. */
  replacing: boolean;
}

export const emptyDeployment = (): DeploymentDraft => ({
  deployed: true,
  url: "",
  key: "",
  replacing: false,
});

/** What an environment deploys of an application, as saved: its address, when its key was sealed. */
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
export function savedUrl(url: string) {
  const parsed = connectionTestSchema.shape.url.safeParse(url);
  return parsed.success ? parsed.data : url;
}

/**
 * The key a deployment of an API goes with: the one typed, the one the tool keeps (at its own
 * address only, unless the viewer replaces it), or none yet; a web app takes none.
 */
export function keyOf(
  application: DeploymentApplication,
  draft: DeploymentDraft,
  kept: KeptDeployment | undefined,
): "none" | "typed" | "kept" | "missing" {
  if (application.type === "web") {
    return "none";
  }
  if (draft.key.trim() !== "") {
    return "typed";
  }
  return keepsKey(draft, kept) && !draft.replacing ? "kept" : "missing";
}

/** The tool keeps a key for the address typed: the one it was sealed for. */
function keepsKey(draft: DeploymentDraft, kept: KeptDeployment | undefined) {
  return kept?.keySetAt != null && savedUrl(draft.url) === kept.url;
}

/** What a connection test said, in words: what answered, or why it did not. */
export function resultText(result: ConnectionResult, slug: string) {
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
export type TestState =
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
 * An application in an environment, in a form: whether the environment deploys it, at which
 * address, with which key for an API (the one the tool keeps, at its own address, or a new one),
 * and a test of that address before it is saved. Its anchor is the identifier of the application.
 */
export function DeploymentFields({
  application,
  environmentName,
  value,
  onChange,
  kept,
  test,
  onTest,
  errors,
  browser = false,
}: {
  application: DeploymentApplication;
  environmentName: string;
  value: DeploymentDraft;
  onChange: (value: DeploymentDraft) => void;
  /** What the environment deploys of it, as saved; none for a new environment. */
  kept?: KeptDeployment | undefined;
  test: TestState | undefined;
  onTest: () => void;
  /** What the form refused, by field: `url`, `key`. */
  errors: Partial<Record<"url" | "key", string>>;
  /**
   * Read by the browser (Local, ADR 0020): an address on this machine, and no key, which stays in
   * the browser; the server of the tool cannot reach it to test it.
   */
  browser?: boolean;
}) {
  const id = useId();
  const Icon = application.type === "web" ? AppWindow : Server;
  const where = environmentName.trim() || "cet environnement";
  const key = keyOf(application, value, kept);
  const sealed = keepsKey(value, kept);
  // A key is kept, but for another address: a new address needs the key again.
  const moved = kept?.keySetAt != null && !sealed && value.url.trim() !== "";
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
          <Switch.Root
            checked={value.deployed}
            onCheckedChange={(deployed) => onChange({ ...value, deployed })}
            className="hit-area inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border bg-muted transition-colors data-[checked]:bg-primary"
          >
            <Switch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-background shadow transition-transform data-[checked]:translate-x-4" />
          </Switch.Root>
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
            {!browser &&
              application.type === "api" &&
              (sealed && !value.replacing ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-sm font-medium">Clé d'administration</span>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <p className="text-sm">
                      Clé enregistrée
                      <span className="text-muted-foreground">
                        {" "}
                        · scellée le {day(kept!.keySetAt!)} : elle ne se lit plus
                      </span>
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Remplacer la clé ${ofName(application.name)}`}
                      onClick={() => onChange({ ...value, replacing: true, key: "" })}
                    >
                      Remplacer
                    </Button>
                  </div>
                </div>
              ) : (
                <Field data-invalid={errors.key !== undefined}>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor={`${id}-key`}>Clé d'administration</FieldLabel>
                    {sealed && value.replacing && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-label={`Annuler : garder la clé enregistrée ${ofName(application.name)}`}
                        onClick={() => onChange({ ...value, replacing: false, key: "" })}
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
                    aria-invalid={errors.key !== undefined}
                    aria-describedby={`${id}-key-description${errors.key === undefined ? "" : ` ${id}-key-error`}`}
                    onChange={(event) => onChange({ ...value, key: event.target.value })}
                  />
                  <FieldDescription id={`${id}-key-description`}>
                    {moved
                      ? "Une nouvelle adresse demande la clé à nouveau : la clé enregistrée ne va qu'à la sienne."
                      : "ADMIN_API_KEY du .env de l'API : l'outil la scelle et ne la montre plus."}
                  </FieldDescription>
                  {errors.key !== undefined && (
                    <FieldError id={`${id}-key-error`} errors={[{ message: errors.key }]} />
                  )}
                </Field>
              ))}
          </div>
          {!browser && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Tester la connexion ${ofName(application.name)}`}
                disabled={testing || value.url.trim() === "" || key === "missing"}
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
                  : done === undefined
                    ? ""
                    : typeof done.result === "string"
                      ? done.result
                      : resultText(done.result, application.slug)}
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

/** What a test of a deployment sends: the key typed, or the kept one by where it is kept. */
export function testBody(
  application: DeploymentApplication,
  draft: DeploymentDraft,
  kept: KeptDeployment | undefined,
  stored?: { projectId: string; environmentId: string },
): TestConnectionBody {
  const key = keyOf(application, draft, kept);
  return {
    type: application.type,
    url: draft.url,
    ...(key === "typed" ? { key: draft.key.trim() } : {}),
    ...(key === "kept" && stored && application.id
      ? { stored: { ...stored, applicationId: application.id } }
      : {}),
  };
}
