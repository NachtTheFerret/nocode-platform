import { adminKeySchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useState, useSyncExternalStore } from "react";
import { useTranslation, Trans } from "react-i18next";

import { getReadRepositoryArchiveUrl, useGetRepository } from "#src/api/generated/api";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { InlineCode } from "#src/components/ui/inline-code";
import { Input } from "#src/components/ui/input";
import { Shown } from "#src/components/ui/shown";
import { sentenceLink } from "#src/components/ui/text-link";
import { listOf, listOfNodes } from "#src/lib/format";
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
  const { t } = useTranslation(["environments", "common"]);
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
  const addresses = listOf(applications.map((application) => application.url));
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
        setError(t("local.keyInvalid"));
        return;
      }
      if (!keepLocalKey(projectId, environmentId, parsed.data)) {
        setError(t("local.notKept"));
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
            {t("local.title")}
          </h2>
          <p className="text-muted-foreground">
            <Trans
              t={t}
              i18nKey="local.hint"
              components={{ code: <code className="font-mono" /> }}
            />
          </p>
        </div>
        <ol className="flex flex-col gap-3">
          <li className="flex flex-col gap-1">
            {withoutRemote ? (
              <>
                <span className="font-medium">{t("local.steps.getAndStart")}</span>
                <span className="text-muted-foreground">{t("local.withoutRemote")}</span>
                <span className="flex flex-wrap gap-x-4 gap-y-1">
                  {archived !== undefined && (
                    <a
                      href={getReadRepositoryArchiveUrl(projectId, { branch: archived })}
                      download
                      className={cn("hit-area w-fit", sentenceLink)}
                    >
                      {t("local.download", { branch: archived })}
                    </a>
                  )}
                  <Link
                    {...projectSettingsLink(projectSlug, "repository")}
                    className={cn("hit-area w-fit", sentenceLink)}
                  >
                    {t("local.linkRemote")}
                  </Link>
                </span>
                {archived !== undefined && (
                  <span className="text-muted-foreground">
                    {t("local.archiveHint", { branch: archived })}
                  </span>
                )}
                <code className="w-fit rounded-md border bg-muted/40 px-2 py-1 font-mono whitespace-pre">
                  {"pnpm install\npnpm bootstrap\npnpm dev"}
                </code>
              </>
            ) : (
              <>
                <span className="font-medium">{t("local.steps.start")}</span>
                <code className="w-fit rounded-md border bg-muted/40 px-2 py-1 font-mono">
                  pnpm dev
                </code>
                <span className="text-muted-foreground">
                  <Trans
                    t={t}
                    i18nKey="local.firstTime"
                    components={{ code: <code className="font-mono" /> }}
                  />
                </span>
              </>
            )}
            <span className="text-muted-foreground">
              {applications
                .map((application) =>
                  t("local.onPort", { name: application.name, port: portOf(application.url) }),
                )
                .join(", ")}
              .
            </span>
          </li>
          <li className="flex flex-col gap-1">
            <span className="font-medium">{t("local.steps.allow")}</span>
            <span className="text-muted-foreground">{t("local.allowHint")}</span>
          </li>
          <li className="flex flex-col gap-1">
            <Field data-invalid={error !== undefined}>
              <FieldLabel htmlFor={`${id}-key`} className="font-medium">
                {t("local.steps.key")}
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
                <Button onClick={link}>{t("local.link")}</Button>
              </div>
              <FieldDescription id={`${id}-key-description`}>
                <Trans t={t} i18nKey="local.keyHint" components={{ code: <InlineCode /> }} />
              </FieldDescription>
              {error !== undefined && <FieldError errors={[{ message: error }]} />}
            </Field>
          </li>
        </ol>
      </section>
    );
  }

  return (
    <section aria-label={t("local.yours")} className="flex flex-col gap-2 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-muted-foreground">
        <span title={t("local.readAtHint", { addresses })}>
          <Trans
            t={t}
            i18nKey="local.readAt"
            components={{
              addresses: (
                <Shown
                  what={listOfNodes(applications).map((part, index) =>
                    typeof part === "string" ? (
                      <Fragment key={index}>{part}</Fragment>
                    ) : (
                      <code key={part.url} className="font-mono">
                        {part.url}
                      </code>
                    ),
                  )}
                />
              ),
            }}
          />
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          title={t("local.forgetHint")}
          onClick={() => {
            forgetLocalKey(projectId, environmentId);
            void refresh();
          }}
        >
          {t("local.forget")}
        </Button>
      </p>
      {unreachable && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-xl border border-status-waiting/40 bg-status-waiting/10 p-4"
        >
          <p className="font-medium">{t("local.silent")}</p>
          <p>
            <Trans
              t={t}
              i18nKey="local.silentHint"
              components={{
                code: <code className="font-mono" />,
                addresses: (
                  <Shown
                    what={listOfNodes(applications).map((part, index) =>
                      typeof part === "string" ? (
                        <Fragment key={index}>{part}</Fragment>
                      ) : (
                        <code key={part.url} className="font-mono">
                          {new URL(part.url).host}
                        </code>
                      ),
                    )}
                  />
                ),
              }}
            />
            {checkedAt && (
              <>
                {" "}
                <Trans
                  t={t}
                  i18nKey="local.tried"
                  components={{ when: <Time value={checkedAt} /> }}
                />
              </>
            )}
          </p>
          <div>
            <Button variant="outline" size="sm" onClick={onRetry}>
              {t("common:actions.retry")}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
