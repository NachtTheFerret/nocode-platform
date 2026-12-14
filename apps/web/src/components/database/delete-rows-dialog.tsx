import { Dialog } from "@base-ui/react/dialog";
import { Trash2 } from "lucide-react";
import { useState } from "react";

import { type Pointing, pointingSaid, refuses } from "#src/components/database/pointing-rows";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { sentenceLink } from "#src/components/ui/text-link";
import { plural } from "#src/lib/format";
import { cn } from "#src/lib/utils";

/**
 * The red of a destructive button on a dialog, a little lighter in the dark theme, as the other
 * deletions have it: on the surface of a dialog, the usual tint leaves its text at 4.49:1.
 */
const onDialog = "dark:bg-destructive/15 dark:hover:bg-destructive/25";

/** The keys a dialog names before « et N autres ». */
const NAMED = 5;

/**
 * « Supprimer N lignes » of a table, asked once: the rows go from the base of the environment, and
 * nothing brings them back. Each is named by its key, the first few. The rows of other tables
 * that point at them are counted, and what the deletion does to them is said (J10).
 */
export function DeleteRowsDialog({
  table,
  environment,
  keys,
  pointing,
  open,
  onOpenChange,
  onDelete,
  onShow,
}: {
  table: string;
  /** The name of the environment, whose base loses them. */
  environment: string;
  /** The keys of the rows, as said to a person. */
  keys: readonly string[];
  /** The rows that point at them, per key; undefined while they are counted. */
  pointing: readonly Pointing[] | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Settles once they are deleted, or rejects with what to say. */
  onDelete: () => Promise<void>;
  /** Shows the rows that point at the one deleted, in their table. */
  onShow: (pointing: Pointing) => void;
}) {
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setFailure(undefined);
  }
  const count = keys.length;
  const rows = plural(count, "ligne", "lignes");

  const confirm = async () => {
    setSending(true);
    setFailure(undefined);
    try {
      await onDelete();
      onOpenChange(false);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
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
      className="flex w-[min(calc(100vw-2rem),28rem)] flex-col gap-3 p-5"
    >
      <Dialog.Title className="text-base font-semibold">
        Supprimer {count === 1 ? "une ligne" : `${count} ${rows}`} de{" "}
        <span className="font-mono">{table}</span> ?
      </Dialog.Title>
      <Dialog.Description render={<div />} className="flex flex-col gap-2 text-sm">
        <ul className="flex flex-col gap-0.5 font-mono text-xs text-muted-foreground">
          {keys.slice(0, NAMED).map((key) => (
            <li key={key} className="truncate" title={key}>
              {key}
            </li>
          ))}
          {count > NAMED && (
            <li className="font-sans">
              et {count - NAMED} {plural(count - NAMED, "autre", "autres")}
            </li>
          )}
        </ul>
        {pointing === undefined ? (
          <p className="text-muted-foreground">
            Recherche des lignes qui renvoient à {count === 1 ? "celle-ci" : "celles-ci"}…
          </p>
        ) : (
          pointing.map((item) => (
            <p
              key={`${item.table}:${item.columns.join(",")}`}
              className={cn(refuses(item) && "text-destructive")}
            >
              {pointingSaid(item, count)}
              {item.value !== undefined && (
                <>
                  {" "}
                  <button type="button" className={sentenceLink} onClick={() => onShow(item)}>
                    Voir {item.count === 1 ? "cette ligne" : "ces lignes"}
                  </button>
                </>
              )}
            </p>
          ))
        )}
        <p>
          {count === 1 ? "Elle est supprimée" : "Elles sont supprimées"} de la base de {environment}
          . Cela ne s'annule pas.
        </p>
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
          <Trash2 aria-hidden />{" "}
          {sending
            ? "Suppression…"
            : `Supprimer ${count === 1 ? "la ligne" : `les ${count} ${rows}`}`}
        </Button>
      </div>
    </DialogShell>
  );
}
