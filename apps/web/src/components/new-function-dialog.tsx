import { Dialog } from "@base-ui/react/dialog";
import {
  checkNewFunction,
  createFunction,
  functionPathOf,
  isSlug,
  type NewFunction,
} from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Check, FilePlus, SquareFunction } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { saveCreation, settledFile, useNearestModule } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { fileName } from "#src/lib/files";

// « Nouvelle fonction » (mockup V3-nouvel-element, lot 8 of the big test): its file in the folder
// `functions/` of the one chosen, a class of steps (ADR 0023) with a first one, empty, and the
// class in the providers of the nearest module, where the workflows of that module find it.
// Saved as drafts, all or none.

export function NewFunctionDialog({
  projectId,
  branch,
  folder,
  drafts,
  open,
  onOpenChange,
  onCreated,
}: {
  projectId: string;
  branch: string;
  /** The folder chosen: the one last gone to in the explorer, or that of the file open. */
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Made: the path of its file. */
  onCreated: (path: string) => void;
}) {
  const { t } = useTranslation(["creating", "common"]);
  const queryClient = useQueryClient();
  const nameId = useId();
  const [slug, setSlug] = useState("");
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  const index = useIndexWithDrafts(projectId, branch, { enabled: open });
  const { entries, modulePath, module, placeProblem } = useNearestModule({
    projectId,
    branch,
    folder,
    drafts,
    open,
    nothing: t("function.nothing"),
  });

  const fn: NewFunction = { folder, slug: slug.trim() };
  const file = functionPathOf(fn);
  const elements = index.data?.elements ?? [];
  // The keys of its steps start with its slug: two functions of a slug would share them.
  const takenBy = elements.find(
    (element) => element.kind === "function" && element.slug === fn.slug,
  );
  const problem =
    checkNewFunction(fn) ??
    (takenBy ? t("nameTaken", { name: fn.slug, path: takenBy.path }) : undefined) ??
    ((entries ?? []).some((entry) => entry.path === file) ||
    elements.some((element) => element.path === file) ||
    drafts.drafts.some((draft) => draft.path === file)
      ? t("fileExists", { file: fileName(file) })
      : undefined);

  const reset = () => {
    setSlug("");
    setTried(false);
    setFailure(undefined);
  };

  const submit = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    setTried(true);
    setFailure(undefined);
    if (placeProblem !== undefined || problem !== undefined || modulePath === undefined) return;
    setSending(true);
    try {
      // Read again as it is now, once what its pane saves is saved.
      const settled = await settledFile(projectId, branch, modulePath);
      if ("failure" in settled) {
        setFailure(settled.failure);
        return;
      }
      if (!settled.shown) {
        setFailure(t("gone", { path: modulePath }));
        return;
      }
      const created = createFunction(fn, { path: modulePath, text: settled.shown.text });
      if ("refused" in created) {
        setFailure(created.refused);
        return;
      }
      await saveCreation({
        projectId,
        branch,
        drafts,
        files: created.files,
        read: new Map([[modulePath, settled.shown]]),
        queryClient,
      });
      reset();
      onCreated(created.files[0]!.path);
    } catch (error) {
      setFailure(t("failed", { reason: repositoryRefusal(error) }));
    } finally {
      setSending(false);
    }
  };

  const shown = placeProblem ?? (tried ? problem : undefined) ?? failure;
  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (sending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
      placement="top"
      className="flex w-[min(calc(100vw-2rem),36rem)] max-w-none flex-col gap-4 p-5"
    >
      <div className="flex items-start gap-3">
        <SquareFunction aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">{t("function.title")}</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            {folder === "" ? (
              t("inRoot")
            ) : (
              <Trans
                t={t}
                i18nKey="in"
                values={{ path: `${folder}/` }}
                components={{ path: <code className="font-mono break-all" /> }}
              />
            )}
          </Dialog.Description>
        </div>
      </div>
      <form
        noValidate
        onSubmit={(formEvent) => void submit(formEvent)}
        className="flex flex-col gap-4"
      >
        <Field>
          <FieldLabel htmlFor={nameId}>{t("name")}</FieldLabel>
          <Input
            id={nameId}
            value={slug}
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            placeholder={t("function.nameExample")}
            aria-describedby={`${nameId}-hint`}
            onChange={(changed) => setSlug(changed.target.value)}
          />
          <FieldDescription
            id={`${nameId}-hint`}
            className="flex flex-wrap justify-between gap-x-3"
          >
            <span>
              <Trans
                t={t}
                i18nKey="function.nameHint"
                values={{ step: `${isSlug(fn.slug) ? fn.slug : t("function.nameExample")}.run` }}
                components={{ step: <code className="font-mono" /> }}
              />
            </span>
            {takenBy ? (
              <span className="text-destructive">
                {t("nameOf", { file: fileName(takenBy.path) })}
              </span>
            ) : (
              isSlug(fn.slug) &&
              index.data && (
                <span className="text-status-success flex items-center gap-1">
                  <Check aria-hidden className="size-3.5" /> {t("free")}
                </span>
              )
            )}
          </FieldDescription>
        </Field>
        {/* Its file once it has a name: « functions/.function.ts » said nothing (J6). */}
        {modulePath && module.data && isSlug(fn.slug) && (
          <div role="note" className="flex items-start gap-2 rounded-lg border p-3 text-sm">
            <FilePlus aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="min-w-0">
              <Trans
                t={t}
                i18nKey="function.creates"
                values={{
                  file: file.slice(folder.length + 1),
                  module: fileName(modulePath),
                }}
                components={{
                  file: <code className="font-mono break-all" />,
                  code: <code className="font-mono" />,
                }}
              />
            </p>
          </div>
        )}
        <FormError message={shown} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            {t("common:actions.cancel")}
          </Dialog.Close>
          <Button type="submit" disabled={sending || placeProblem !== undefined || !module.data}>
            {sending ? t("common:creating") : t("create")}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
