import { Dialog } from "@base-ui/react/dialog";
import { checkNewModule, createModule, modulePathOf } from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Blocks } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { saveCreation, settledFile, useNearestModule } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { fileName, folderOf } from "#src/lib/files";

// « En faire un module » (mockup V3-explorateur, lot 6 of the big test): a folder of an
// application gets its NestJS module, empty, listed in the imports of the nearest module above it.
// The elements created in the folder then go in it. Saved as drafts, both files or none.

/** A file the module writes, as the list of the dialog says it. */
function Touched({ path, kind }: { path: string; kind: "added" | "modified" }) {
  const { t } = useTranslation("creating");
  return (
    <li className="flex min-w-0 items-baseline gap-2">
      <span aria-hidden className="font-mono text-xs text-status-waiting">
        {kind === "added" ? "A" : "M"}
      </span>
      <span className="sr-only">{t(kind === "added" ? "module.added" : "module.modified")} </span>
      <code className="min-w-0 font-mono break-all">
        <span className="text-muted-foreground">{folderOf(path)}/</span>
        {fileName(path)}
      </code>
    </li>
  );
}

export function NewModuleDialog({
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
  /** The folder made a module. */
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Made: the path of its file. */
  onCreated: (path: string) => void;
}) {
  const { t } = useTranslation(["creating", "common"]);
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  // The nearest module from the folder itself: in it, the folder is one already; above it, the
  // module that imports the new one.
  const { modulePath, module, placeProblem } = useNearestModule({
    projectId,
    branch,
    folder,
    drafts,
    open,
    nothing: t("module.nothing"),
  });
  const file = modulePathOf(folder);
  const placeRefusal =
    checkNewModule(folder) ??
    (modulePath !== undefined && folderOf(modulePath) === folder
      ? t("module.exists", { file: fileName(modulePath) })
      : undefined) ??
    placeProblem;
  // Written as the module above reads now: what it refuses is said before anything is asked, there
  // being nothing to type. The click writes it again from the module as it is then.
  const written =
    open && placeRefusal === undefined && modulePath !== undefined && module.data
      ? createModule(folder, { path: modulePath, text: module.data.text })
      : undefined;
  const problem = placeRefusal ?? (written && "refused" in written ? written.refused : undefined);
  // The module that imports the new one, once read and nothing stops it.
  const parent = written && "files" in written ? modulePath : undefined;

  const submit = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    setFailure(undefined);
    if (parent === undefined) return;
    setSending(true);
    try {
      // Read again as it is now, once what its pane saves is saved.
      const settled = await settledFile(projectId, branch, parent);
      if ("failure" in settled) {
        setFailure(settled.failure);
        return;
      }
      if (!settled.shown) {
        setFailure(t("gone", { path: parent }));
        return;
      }
      const created = createModule(folder, { path: parent, text: settled.shown.text });
      if ("refused" in created) {
        setFailure(created.refused);
        return;
      }
      await saveCreation({
        projectId,
        branch,
        drafts,
        files: created.files,
        read: new Map([[parent, settled.shown]]),
        queryClient,
      });
      setFailure(undefined);
      onCreated(created.files[0]!.path);
    } catch (error) {
      setFailure(t("failed", { reason: repositoryRefusal(error) }));
    } finally {
      setSending(false);
    }
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (sending) return;
        if (!next) setFailure(undefined);
        onOpenChange(next);
      }}
      className="flex w-[min(calc(100vw-2rem),32rem)] max-w-none flex-col gap-4 p-5"
    >
      <div className="flex items-start gap-3">
        <Blocks aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">{t("module.title")}</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            <code className="font-mono break-all">{folder}/</code>
          </Dialog.Description>
        </div>
      </div>
      <form
        noValidate
        onSubmit={(formEvent) => void submit(formEvent)}
        className="flex flex-col gap-4"
      >
        {parent && (
          <>
            <p className="text-sm">
              <Trans
                t={t}
                i18nKey="module.creates"
                values={{ file: fileName(file), parent: fileName(parent) }}
                components={{ file: <code className="font-mono break-all" /> }}
              />
            </p>
            <ul
              aria-label={t("module.files")}
              className="flex flex-col gap-1 rounded-lg border p-3 text-sm"
            >
              <Touched path={file} kind="added" />
              <Touched path={parent} kind="modified" />
            </ul>
          </>
        )}
        <FormError message={problem ?? failure} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            {t("common:actions.cancel")}
          </Dialog.Close>
          <Button type="submit" disabled={sending || !parent}>
            {sending ? t("common:creating") : t("module.create")}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
