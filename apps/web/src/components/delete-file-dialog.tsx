import { Dialog } from "@base-ui/react/dialog";
import { Trash2 } from "lucide-react";
import { useState } from "react";

import type { DraftsDraftsItemKind } from "#src/api/generated/api.schemas";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { InlineCode } from "#src/components/ui/inline-code";
import { fileName } from "#src/lib/files";

/**
 * The red of a destructive button on a dialog, a little lighter in the dark theme, as the other
 * deletions have it: on the surface of a dialog, the usual tint leaves its text at 4.49:1.
 */
const onDialog = "dark:bg-destructive/15 dark:hover:bg-destructive/25";

/**
 * « Supprimer » a file from the explorer's menu (F-deplacer), asked once: the deletion is a draft
 * until the next commit, which « Garder le fichier » gives up. What it does lose is said: the
 * changes of a file modified, the whole of a file that only a draft adds.
 */
export function DeleteFileDialog({
  path,
  branch,
  kind,
  open,
  onOpenChange,
  onDelete,
  finalFocus,
}: {
  /** The file, kept while the dialog closes. */
  path: string;
  branch: string;
  /** Its draft, if it has one. */
  kind: DraftsDraftsItemKind | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Settles once it is deleted, or rejects with why not. */
  onDelete: (path: string) => Promise<void>;
  /** What takes the focus once it closes. */
  finalFocus?: Dialog.Popup.Props["finalFocus"];
}) {
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setFailure(undefined);
  }

  const confirm = async () => {
    setSending(true);
    setFailure(undefined);
    try {
      await onDelete(path);
      onOpenChange(false);
    } catch (error) {
      setFailure(`Rien n'est supprimé : ${repositoryRefusal(error)}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <DialogShell
      alert
      open={open}
      onOpenChange={(next) => {
        if (!sending) onOpenChange(next);
      }}
      finalFocus={finalFocus}
      className="flex w-[min(calc(100vw-2rem),28rem)] flex-col gap-3 p-5"
    >
      <Dialog.Title className="text-base font-semibold">
        Supprimer <span className="font-mono">{fileName(path)}</span> ?
      </Dialog.Title>
      <Dialog.Description render={<div />} className="flex flex-col gap-2 text-sm">
        <p className="break-all text-muted-foreground">
          <InlineCode>{path}</InlineCode>
        </p>
        {kind === "added" ? (
          <p>
            Ce fichier n'existe que dans vos changements : il disparaît, avec ce qu'il contient.
          </p>
        ) : (
          <>
            <p>
              Il sera supprimé de <InlineCode>{branch}</InlineCode> au prochain commit. D'ici là,
              vous pouvez l'ouvrir et cliquer sur « Garder le fichier ».
            </p>
            {kind === "modified" && <p>Vos modifications de ce fichier seront perdues.</p>}
          </>
        )}
      </Dialog.Description>
      {failure !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
          Annuler
        </Dialog.Close>
        <Button
          variant="destructive"
          className={onDialog}
          disabled={sending}
          onClick={() => void confirm()}
        >
          <Trash2 aria-hidden /> {sending ? "Suppression…" : "Supprimer"}
        </Button>
      </div>
    </DialogShell>
  );
}
