import { adminKeySchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState, useSyncExternalStore } from "react";

import { getReadRepositoryArchiveUrl, useGetRepository } from "#src/api/generated/api";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { InlineCode } from "#src/components/ui/inline-code";
import { Input } from "#src/components/ui/input";
import { sentenceLink } from "#src/components/ui/text-link";
import { projectSettingsLink } from "#src/lib/links";
import { forgetLocalKey, keepLocalKey, localKey, onLocalKeys } from "#src/lib/local/key";
import { cn } from "#src/lib/utils";

/** An application of Local, at the address its environment names. */
export interface LocalApplication {
  name: string;
  url: string;
}

const portOf = (url: string) => {
  try {
    return new URL(url).port || (url.startsWith("https:") ? "443" : "80");
  } catch {
    return "?";
  }
};

/** Whether this browser keeps the key of Local, as it changes, here or in another tab. */
export function useLocalKey(projectId: string, environmentId: string) {
  return useSyncExternalStore(onLocalKeys, () => localKey(projectId, environmentId));
}

/**
 * Local on the dashboard (ADR 0020): until this browser has its key, how to link it; then where
 * it is read, and how to forget the key; when nothing answers, what to start.
 */
export function LocalLink({
  projectId,
  projectSlug,
  environmentId,
  branch,
  applications,
  unreachable,
  checkedAt,
  onRetry,
}: {
  projectId: string;
  /** Where its repository is set: a project with no remote is linked there first. */
  projectSlug: string;
  environmentId: string;
  /** The branch Local runs, whose code a project with no remote downloads; null: none set. */
  branch: string | null;
  applications: LocalApplication[];
  /** Nothing answers on this machine: the project is not started. */
  unreachable: boolean;
  checkedAt: string | undefined;
  onRetry: () => void;
}) {
  const queryClient = useQueryClient();
  const key = useLocalKey(projectId, environmentId);
  const repository = useGetRepository(projectId);
  // No remote: its code lives on the execution server only, and this machine cannot have it until
  // the project is linked to a remote and cloned (first pass of the staging test of 2026-12-13).
  // Unknown yet, the step is the usual one.
  const withoutRemote = repository.data !== undefined && repository.data.remote === null;
  // The code to download: of Local's branch, else of the main one; none while the execution
  // server does not answer, as its branches are not known.
  const workspace = repository.data?.workspace;
  const archived = workspace
    ? branch !== null && workspace.branches.some((candidate) => candidate.name === branch)
      ? branch
      : workspace.defaultBranch
    : undefined;
  const id = useId();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string>();
  const addresses = applications.map((application) => application.url).join(" et ");
  // Read again with the key it has now: what was read with the one before, or with none, is not
  // shown meanwhile. The relay, told of the key as it changes, already forgot the health it shares.
  const refresh = () =>
    queryClient.resetQueries({
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes(`/environments/${environmentId}`),
    });

  if (key === null) {
    const link = () => {
      const parsed = adminKeySchema.safeParse(typed);
      if (!parsed.success) {
        setError(
          "La clé ADMIN_API_KEY du .env d'une application : 32 caractères au moins, sans espace",
        );
        return;
      }
      if (!keepLocalKey(projectId, environmentId, parsed.data)) {
        setError(
          "Ce navigateur ne garde rien : autorisez le stockage de ce site, puis recommencez.",
        );
        return;
      }
      setTyped("");
      setError(undefined);
      void refresh();
    };
    return (
      <section
        aria-labelledby={`${id}-title`}
        className="flex flex-col gap-4 rounded-xl border bg-card p-4 text-sm"
      >
        <div className="flex flex-col gap-1">
          <h2 id={`${id}-title`} className="text-base font-semibold">
            Relier votre projet local
          </h2>
          <p className="text-muted-foreground">
            Local, c'est le projet qui tourne sur votre machine. Ce navigateur le lit directement
            sur <code className="font-mono">localhost</code> : ses données ne passent pas par le
            serveur de l'outil.
          </p>
        </div>
        <ol className="flex flex-col gap-3">
          <li className="flex flex-col gap-1">
            {withoutRemote ? (
              <>
                <span className="font-medium">
                  1. Mettez le projet sur votre machine, puis lancez-le
                </span>
                <span className="text-muted-foreground">
                  Son code n'est que sur le serveur d'exécution de l'outil : votre machine ne peut
                  pas l'avoir tel quel. Téléchargez-le, ou reliez-le à un dépôt distant (GitHub,
                  GitLab…) et clonez ce dépôt sur votre machine. Puis, dans son dossier :
                </span>
                <span className="flex flex-wrap gap-x-4 gap-y-1">
                  {archived !== undefined && (
                    <a
                      href={getReadRepositoryArchiveUrl(projectId, { branch: archived })}
                      download
                      className={cn("hit-area w-fit", sentenceLink)}
                    >
                      Télécharger le code de {archived} (.zip)
                    </a>
                  )}
                  <Link
                    {...projectSettingsLink(projectSlug, "repository")}
                    className={cn("hit-area w-fit", sentenceLink)}
                  >
                    Relier un dépôt distant
                  </Link>
                </span>
                {archived !== undefined && (
                  <span className="text-muted-foreground">
                    L'archive contient le code commité de {archived}, sans les changements pas
                    encore commités.
                  </span>
                )}
                <code className="w-fit rounded-md border bg-muted/40 px-2 py-1 font-mono">
                  pnpm install && pnpm dev
                </code>
              </>
            ) : (
              <>
                <span className="font-medium">1. Lancez votre projet sur votre machine</span>
                <code className="w-fit rounded-md border bg-muted/40 px-2 py-1 font-mono">
                  pnpm dev
                </code>
              </>
            )}
            <span className="text-muted-foreground">
              {applications
                .map((application) => `${application.name} sur le port ${portOf(application.url)}`)
                .join(", ")}
              .
            </span>
          </li>
          <li className="flex flex-col gap-1">
            <span className="font-medium">2. Autorisez ce site à lire votre machine</span>
            <span className="text-muted-foreground">
              Votre navigateur vous demandera une fois l'accès au réseau local : acceptez-le.
            </span>
          </li>
          <li className="flex flex-col gap-1">
            <Field data-invalid={error !== undefined}>
              <FieldLabel htmlFor={`${id}-key`} className="font-medium">
                3. Collez la clé d'administration locale
              </FieldLabel>
              <div className="flex flex-wrap gap-2">
                <Input
                  id={`${id}-key`}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  className="max-w-md font-mono"
                  value={typed}
                  aria-invalid={error !== undefined}
                  aria-describedby={`${id}-key-description`}
                  onChange={(event) => setTyped(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") link();
                  }}
                />
                <Button onClick={link}>Relier</Button>
              </div>
              <FieldDescription id={`${id}-key-description`}>
                <InlineCode>ADMIN_API_KEY</InlineCode>, dans le <InlineCode>.env</InlineCode> de vos
                applications. Elle reste dans ce navigateur : le serveur de l'outil ne la voit
                jamais.
              </FieldDescription>
              {error !== undefined && <FieldError errors={[{ message: error }]} />}
            </Field>
          </li>
        </ol>
      </section>
    );
  }

  return (
    <section aria-label="Votre projet local" className="flex flex-col gap-2 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-muted-foreground">
        <span title={`Local est lu par ce navigateur sur ${addresses}`}>
          Sur votre machine · lu par ce navigateur sur{" "}
          {applications.map((application, index) => (
            <span key={application.url}>
              {index > 0 && " et "}
              <code className="font-mono">{application.url}</code>
            </span>
          ))}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          title="Oublier la clé d'administration locale gardée dans ce navigateur : il faudra la coller de nouveau"
          onClick={() => {
            forgetLocalKey(projectId, environmentId);
            void refresh();
          }}
        >
          Oublier la clé de ce navigateur
        </Button>
      </p>
      {unreachable && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-xl border border-status-waiting/40 bg-status-waiting/10 p-4"
        >
          <p className="font-medium">Votre projet local ne répond pas</p>
          <p>
            Rien ne répond sur{" "}
            {applications.map((application, index) => (
              <span key={application.url}>
                {index > 0 && ", "}
                <code className="font-mono">{new URL(application.url).host}</code>
              </span>
            ))}
            . Lancez <code className="font-mono">pnpm dev</code>, puis Réessayer.
            {checkedAt && (
              <>
                {" "}
                Essayé <Time value={checkedAt} />.
              </>
            )}
          </p>
          <div>
            <Button variant="outline" size="sm" onClick={onRetry}>
              Réessayer
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
