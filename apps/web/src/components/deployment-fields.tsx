import { Switch } from "@base-ui/react/switch";
import { AppWindow, Server } from "lucide-react";
import { useId, useState } from "react";

import { testConnection } from "#src/api/generated/api";
import type { ConnectionResult } from "#src/api/generated/api.schemas";
import { errorMessage } from "#src/components/form";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { PROBLEM } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** What a form says an environment does with an application, as typed. */
export interface DeploymentDraft {
  deployed: boolean;
  url: string;
  key: string;
}

export const emptyDeployment = (): DeploymentDraft => ({ deployed: true, url: "", key: "" });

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
export function resultOk(result: ConnectionResult, slug: string) {
  return (
    result.state === "up" &&
    (result.self === null || result.self === undefined || result.self === slug)
  );
}

/**
 * An application in an environment, in a form: whether the environment deploys it, at which
 * address, with which key for an API, and a test of that address before it is saved.
 */
export function DeploymentFields({
  application,
  environmentName,
  value,
  onChange,
  errors,
}: {
  application: { slug: string; name: string; type: "api" | "web" };
  environmentName: string;
  value: DeploymentDraft;
  onChange: (value: DeploymentDraft) => void;
  /** What the form refused, by field: `url`, `key`. */
  errors: Partial<Record<"url" | "key", string>>;
}) {
  const id = useId();
  const [result, setResult] = useState<ConnectionResult | string>();
  const [testing, setTesting] = useState(false);
  const Icon = application.type === "web" ? AppWindow : Server;
  const test = async () => {
    setTesting(true);
    setResult(undefined);
    try {
      setResult(
        await testConnection({
          type: application.type,
          url: value.url,
          ...(application.type === "api" && value.key !== "" ? { key: value.key } : {}),
        }),
      );
    } catch (failure) {
      setResult(errorMessage(failure as Error));
    } finally {
      setTesting(false);
    }
  };
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <legend className="sr-only">{`${application.name} dans ${environmentName || "cet environnement"}`}</legend>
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
            className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border bg-muted transition-colors data-[checked]:bg-primary pointer-coarse:after:absolute pointer-coarse:after:-inset-3"
          >
            <Switch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-background shadow transition-transform data-[checked]:translate-x-4" />
          </Switch.Root>
          <span>
            <span className="sr-only">{application.name} : </span>
            Déployée dans {environmentName || "cet environnement"}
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
                  application.type === "web"
                    ? "https://boutique.example"
                    : "https://api.boutique.example"
                }
                aria-invalid={errors.url !== undefined}
                aria-describedby={errors.url === undefined ? undefined : `${id}-url-error`}
                onChange={(event) => onChange({ ...value, url: event.target.value })}
              />
              {errors.url !== undefined && (
                <FieldError id={`${id}-url-error`} errors={[{ message: errors.url }]} />
              )}
            </Field>
            {application.type === "api" && (
              <Field data-invalid={errors.key !== undefined}>
                <FieldLabel htmlFor={`${id}-key`}>Clé d'administration</FieldLabel>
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
                  ADMIN_API_KEY du .env de l'API : l'outil la scelle et ne la montre plus.
                </FieldDescription>
                {errors.key !== undefined && (
                  <FieldError id={`${id}-key-error`} errors={[{ message: errors.key }]} />
                )}
              </Field>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={testing || value.url.trim() === ""}
              onClick={() => void test()}
            >
              Tester la connexion
            </Button>
            <p
              role="status"
              className={cn(
                "text-sm",
                result === undefined
                  ? "text-muted-foreground"
                  : typeof result !== "string" && resultOk(result, application.slug)
                    ? "text-status-completed"
                    : "text-destructive",
              )}
            >
              {testing
                ? "Test en cours…"
                : result === undefined
                  ? ""
                  : typeof result === "string"
                    ? result
                    : resultText(result, application.slug)}
            </p>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          Non déployée : l'outil n'a pas d'adresse pour elle dans{" "}
          {environmentName || "cet environnement"}.
        </p>
      )}
    </fieldset>
  );
}
