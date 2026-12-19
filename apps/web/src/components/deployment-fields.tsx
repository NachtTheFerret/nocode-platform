import { connectionTestSchema, servesAdmin } from "@repo/schemas";
import { AppWindow, Server } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { testConnection } from "#src/api/generated/api";
import type { ConnectionResult, TestConnectionBody } from "#src/api/generated/api.schemas";
import { errorMessage } from "#src/components/form";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { InlineCode } from "#src/components/ui/inline-code";
import { Input } from "#src/components/ui/input";
import { Switch } from "#src/components/ui/switch";
import { i18n } from "#src/i18n/i18n";
import { perLanguage } from "#src/lib/format";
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
  if (!servesAdmin(application)) {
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
    ? i18n.t("environments:key.againShort")
    : i18n.t("environments:key.missing");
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
      return i18n.t("environments:test.web", { status: result.http.status, ms: result.ms });
    }
    const values = { revision: result.revision ?? 0, ms: result.ms };
    const { self } = result;
    if (self === null || self === undefined) {
      return i18n.t("environments:test.up", values);
    }
    return self === slug
      ? i18n.t("environments:test.upAs", { ...values, self })
      : i18n.t("environments:test.upAsOther", { ...values, self, slug });
  }
  return result.message
    ? i18n.t("environments:test.failedSaying", {
        problem: PROBLEM[result.state],
        message: result.message,
      })
    : i18n.t("environments:test.failed", { problem: PROBLEM[result.state] });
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
    return i18n.t("environments:test.impossible");
  }
  if (result.state !== "up") {
    return i18n.t("environments:test.failedShort", {
      problem: PROBLEM_SHORT[result.state].toLowerCase(),
    });
  }
  return resultOk(result, slug)
    ? i18n.t("environments:test.responds")
    : i18n.t("environments:test.failedAs", { self: result.self });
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
const days = perLanguage(
  // The month in letters in English, whose readers do not agree on which number it is.
  (language) =>
    new Intl.DateTimeFormat(language, { dateStyle: language === "en" ? "medium" : "short" }),
);
const day = (iso: string) => days().format(new Date(iso));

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
  const { t } = useTranslation(["environments", "common"]);
  const id = useId();
  if (sealedAt !== null && !value.replacing && !moved) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">{t("key.label")}</span>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-sm">
            <Trans
              t={t}
              i18nKey="key.sealed"
              values={{ day: day(sealedAt) }}
              components={{ hint: <span className="text-muted-foreground" /> }}
            />
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t("key.replace")}
            onClick={() => onChange({ replacing: true, key: "" })}
          >
            {t("common:actions.replace")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <Field data-invalid={error !== undefined}>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={`${id}-key`}>{t("key.label")}</FieldLabel>
        {sealedAt !== null && value.replacing && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={t("key.keep")}
            onClick={() => onChange({ replacing: false, key: "" })}
          >
            {t("common:actions.cancel")}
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
          t("key.again")
        ) : (
          <Trans t={t} i18nKey="key.hint" components={{ code: <InlineCode /> }} />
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
  const { t } = useTranslation("environments");
  const id = useId();
  const Icon = application.type === "web" ? AppWindow : Server;
  const where = environmentName.trim() || t("form.thisEnvironment");
  const testing = test?.status === "testing";
  const done = test?.status === "done" ? test : undefined;
  return (
    <fieldset
      id={application.slug}
      className="flex scroll-mt-[calc(var(--header-h)+1rem)] flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <legend className="sr-only">{t("deployment.in", { name: application.name, where })}</legend>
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
            <Trans
              t={t}
              i18nKey="deployment.deployedIn"
              values={{ name: application.name, where }}
              components={{ hidden: <span className="sr-only" /> }}
            />
          </span>
        </label>
      </div>
      {value.deployed ? (
        <>
          <div className="grid gap-3 @lg/page:grid-cols-2">
            <Field data-invalid={errors.url !== undefined}>
              <FieldLabel htmlFor={`${id}-url`}>{t("deployment.url")}</FieldLabel>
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
                  <Trans
                    t={t}
                    i18nKey="deployment.localUrlHint"
                    components={{ code: <code className="font-mono" /> }}
                  />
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
                aria-label={t("deployment.testOf", { name: application.name })}
                disabled={testing || value.url.trim() === "" || keyMissing}
                onClick={onTest}
              >
                {t("deployment.test")}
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
                  ? t("deployment.testing")
                  : done !== undefined
                    ? resultText(done.result, application.slug)
                    : keyMissing && value.url.trim() !== ""
                      ? t("deployment.keyFirst")
                      : ""}
              </p>
              {done !== undefined && (
                <span className="text-xs text-muted-foreground">
                  <Trans
                    t={t}
                    i18nKey="deployment.testedAt"
                    components={{ date: <Time value={done.at} /> }}
                  />
                </span>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t("deployment.none", { where })}</p>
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
