import { Dialog } from "@base-ui/react/dialog";
import { repositoryPathSchema } from "@repo/schemas";
import { FolderInput } from "lucide-react";
import { useId, useState } from "react";

import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { InlineCode } from "#src/components/ui/inline-code";
import { Input } from "#src/components/ui/input";
import { fileName, folderOf } from "#src/lib/files";
import { cn } from "#src/lib/utils";

/** The path a file takes in a folder typed: its slashes around are no folder of their own. */
export function pathIn(folder: string, name: string) {
  const trimmed = folder.trim().replace(/^\/+|\/+$/g, "");
  return trimmed === "" ? name : `${trimmed}/${name}`;
}

/**
 * « Déplacer vers… » a file from the explorer's menu (F-deplacer): the folder it goes to, typed or
 * picked among the folders read, and the path it takes there, said as it is typed. Like the rest,
 * the move is a draft until the next commit: the file deleted at its old path, added at its new.
 */
export function MoveFileDialog({
  path,
  branch,
  folders,
  open,
  onOpenChange,
  onMove,
  finalFocus,
}: {
  /** The file, kept while the dialog closes. */
  path: string;
  branch: string;
  /** The folders the tree has read, to pick from. */
  folders: readonly string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Settles once it is moved, or rejects with why not. */
  onMove: (to: string) => Promise<void>;
  /** What takes the focus once it closes. */
  finalFocus?: Dialog.Popup.Props["finalFocus"];
}) {
  const id = useId();
  const [folder, setFolder] = useState(folderOf(path));
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setFolder(folderOf(path));
      setFailure(undefined);
    }
  }

  const to = pathIn(folder, fileName(path));
  const problem = !repositoryPathSchema.safeParse(to).success
    ? "Ce dossier ne convient pas : ni « \\ », ni « . », « .. » ou « .git » entre deux « / »."
    : to === path
      ? "Le fichier est déjà dans ce dossier."
      : undefined;

  const confirm = async () => {
    if (problem !== undefined || sending) return;
    setSending(true);
    setFailure(undefined);
    try {
      await onMove(to);
      onOpenChange(false);
    } catch (error) {
      setFailure(`Rien n'est déplacé : ${repositoryRefusal(error)}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (!sending) onOpenChange(next);
      }}
      finalFocus={finalFocus}
      className="flex w-[min(calc(100vw-2rem),30rem)] flex-col gap-4 p-5"
    >
      <div className="flex flex-col gap-1">
        <Dialog.Title className="text-base font-semibold">
          Déplacer <span className="font-mono break-all">{fileName(path)}</span>
        </Dialog.Title>
        <Dialog.Description className="text-sm text-muted-foreground">
          Il sera à son nouveau chemin sur <InlineCode>{branch}</InlineCode> au prochain commit.
        </Dialog.Description>
      </div>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void confirm();
        }}
        className="flex flex-col gap-4"
      >
        <Field>
          <FieldLabel htmlFor={`${id}-folder`}>Dossier de destination</FieldLabel>
          <Input
            id={`${id}-folder`}
            value={folder}
            list={`${id}-folders`}
            readOnly={sending}
            autoComplete="off"
            spellCheck={false}
            placeholder="La racine de la branche"
            aria-invalid={problem !== undefined || undefined}
            aria-describedby={`${id}-note`}
            className="font-mono"
            onChange={(event) => {
              setFolder(event.target.value);
              setFailure(undefined);
            }}
          />
          <datalist id={`${id}-folders`}>
            {folders.map((known) => (
              <option key={known} value={known} />
            ))}
          </datalist>
          <FieldDescription
            id={`${id}-note`}
            className={cn("break-all", problem !== undefined && "text-destructive")}
          >
            {problem ?? (
              <>
                Nouveau chemin : <span className="font-mono">{to}</span>
              </>
            )}
          </FieldDescription>
        </Field>
        {failure !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            Annuler
          </Dialog.Close>
          <Button type="submit" disabled={sending || problem !== undefined}>
            <FolderInput aria-hidden /> {sending ? "Déplacement…" : "Déplacer"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
