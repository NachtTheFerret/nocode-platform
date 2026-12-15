import { Dialog } from "@base-ui/react/dialog";
import { ListPlus } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import type { AdminTablesTablesItem } from "#src/api/generated/api.schemas";
import { readBulkRows, ROWS_PER_REQUEST, rowsLeft } from "#src/components/database/bulk-rows";
import { RELATIONS_REVISION } from "#src/components/database/relations";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Textarea } from "#src/components/ui/textarea";
import { countOf, formatCount } from "#src/lib/format";
import { useHoldUnload } from "#src/lib/hold-unload";
import { cn } from "#src/lib/utils";

/** The rows the preview shows; the others are counted. */
const PREVIEWED = 10;

/** A value of the preview, as the grid says it. */
function said(value: unknown) {
  if (value === undefined) return "";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value as number | boolean);
}

/**
 * « Ajouter des lignes » to a table at once (gardening test of 2026-12-13, J11): a list in JSON,
 * or rows copied from a spreadsheet or a CSV, read as they are pasted and shown before anything
 * is sent; then sent together, all added or none (revision 15). More than 100 go by the hundred
 * (K18), in their order, until one is refused: those in leave the field, which keeps the others.
 */
export function BulkRowsDialog({
  table,
  revision,
  open,
  onOpenChange,
  onAdd,
  onAdded,
}: {
  table: AdminTablesTablesItem;
  /** The revision of the admin API: before 15 it adds a row at a time. */
  revision: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Adds 100 rows at most, after `before` others of the same paste: settles once they are added,
   * or rejects with what to say.
   */
  onAdd: (rows: Record<string, unknown>[], before: number) => Promise<void>;
  /** Called once none is sent any more, with how many were added. */
  onAdded: (added: number) => void;
}) {
  const id = useId();
  const [text, setText] = useState("");
  /** The rows being sent: how many, and how many are in already. */
  const [sending, setSending] = useState<{ total: number; added: number }>();
  /** Asked to stop once the rows on their way are in. */
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const [failure, setFailure] = useState<string>();
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setText("");
      setFailure(undefined);
    }
  }
  const reading = useMemo(() => readBulkRows(text, table), [text, table]);
  const ready = reading !== undefined && !("error" in reading) ? reading : undefined;
  const able = revision >= RELATIONS_REVISION;
  const byPackets = sending !== undefined && sending.total > ROWS_PER_REQUEST;
  // Left halfway, the first rows would be in and nobody would know how many.
  useHoldUnload(byPackets);
  // The table gone with its page, its next rows are not sent.
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );

  const add = async () => {
    if (!ready) return;
    const { rows } = ready;
    stop.current = false;
    setStopping(false);
    setFailure(undefined);
    let added = 0;
    let said: string | undefined;
    while (added < rows.length && !stop.current) {
      setSending({ total: rows.length, added });
      const packet = rows.slice(added, added + ROWS_PER_REQUEST);
      try {
        await onAdd(packet, added);
      } catch (error) {
        said = error instanceof Error ? error.message : String(error);
        break;
      }
      added += packet.length;
    }
    setSending(undefined);
    onAdded(added);
    if (added === rows.length) {
      onOpenChange(false);
      return;
    }
    const left = rows.length - added;
    said ??= left === 1 ? "L'autre y reste." : `Les ${formatCount(left)} autres y restent.`;
    if (added > 0) {
      setText(rowsLeft(text, added));
      said = `${formatCount(added)} lignes sont ajoutées et ne sont plus dans le champ. ${said}`;
    }
    setFailure(said);
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (sending === undefined) onOpenChange(next);
      }}
      className="flex max-h-[calc(100dvh-2rem)] w-[min(calc(100vw-2rem),48rem)] flex-col gap-3 overflow-y-auto p-5"
    >
      <Dialog.Title className="text-base font-semibold">
        Ajouter des lignes à <span className="font-mono">{table.name}</span>
      </Dialog.Title>
      {able ? (
        <>
          <Dialog.Description className="text-sm text-muted-foreground">
            Collez une liste JSON d'objets, ou des lignes copiées d'un tableur ou d'un CSV, les noms
            des colonnes en première ligne. Une colonne absente ou une cellule vide prend sa valeur
            par défaut. Une date s'écrit 2026-12-05 ou 05/12/2026 (jour, mois, année). Jusqu'à{" "}
            {ROWS_PER_REQUEST} lignes, elles sont ajoutées toutes ou aucune. Au-delà, elles partent
            par paquets de {ROWS_PER_REQUEST}, dans l'ordre : l'ajout s'arrête au premier paquet
            refusé, et les lignes des paquets d'avant restent dans la table.
          </Dialog.Description>
          <label htmlFor={id} className="sr-only">
            Lignes à ajouter
          </label>
          <Textarea
            id={id}
            value={text}
            rows={8}
            spellCheck={false}
            disabled={sending !== undefined}
            aria-invalid={reading !== undefined && "error" in reading}
            aria-describedby={`${id}-read`}
            placeholder={`${table.columns.map((column) => column.name).join("\t")}\n…`}
            onChange={(event) => {
              setText(event.target.value);
              setFailure(undefined);
            }}
            className="font-mono text-xs md:text-xs"
          />
          <p
            id={`${id}-read`}
            aria-live="polite"
            className={cn(
              "text-sm",
              reading !== undefined && "error" in reading
                ? "text-destructive"
                : "text-muted-foreground",
            )}
          >
            {byPackets
              ? `${countOf(sending.added, "ligne ajoutée", "lignes ajoutées")} sur ${formatCount(sending.total)}…`
              : reading === undefined
                ? "Rien de collé."
                : "error" in reading
                  ? reading.error
                  : `${countOf(reading.rows.length, "ligne lue", "lignes lues")} en ${
                      reading.format === "json" ? "JSON" : "CSV"
                    }, à ajouter telles que ci-dessous.`}
          </p>
          {ready?.converted && (
            <p className="text-sm text-muted-foreground">
              {countOf(ready.converted.count, "valeur convertie", "valeurs converties")} : «{" "}
              {ready.converted.from} » devient{" "}
              <span className="font-mono">{ready.converted.to}</span>.
            </p>
          )}
          {ready && (
            <div className="overflow-x-auto rounded-lg border">
              <table aria-label="Aperçu des lignes à ajouter" className="w-full text-xs">
                <thead className="bg-muted/40 text-left">
                  <tr>
                    <th scope="col" className="px-2 py-1 font-medium text-muted-foreground">
                      n°
                    </th>
                    {ready.columns.map((column) => (
                      <th key={column} scope="col" className="px-2 py-1 font-mono font-medium">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ready.rows.slice(0, PREVIEWED).map((row, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- a row pasted has no key yet
                    <tr key={index} className="border-t">
                      <td className="px-2 py-1 text-muted-foreground">{index + 1}</td>
                      {ready.columns.map((column) => (
                        <td key={column} className="max-w-48 truncate px-2 py-1 font-mono">
                          {column in row ? (
                            said(row[column])
                          ) : (
                            <span className="font-sans text-muted-foreground italic">défaut</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {ready.rows.length > PREVIEWED && (
                <p className="border-t px-2 py-1 text-xs text-muted-foreground">
                  et {countOf(ready.rows.length - PREVIEWED, "autre ligne", "autres lignes")}
                </p>
              )}
            </div>
          )}
        </>
      ) : (
        <Dialog.Description className="text-sm">
          L'API de ce projet sert la révision {revision} de l'API d'administration, qui ajoute une
          ligne à la fois. Mettez à jour le code de l'outil, dans les réglages du projet, pour avoir
          la révision {RELATIONS_REVISION} et en ajouter plusieurs ensemble.
        </Dialog.Description>
      )}
      {failure !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        {byPackets ? (
          <Button
            variant="ghost"
            disabled={stopping}
            onClick={() => {
              stop.current = true;
              setStopping(true);
            }}
          >
            {stopping ? "Arrêt…" : "Arrêter"}
          </Button>
        ) : (
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending !== undefined}>
            {able ? "Annuler" : "Fermer"}
          </Dialog.Close>
        )}
        {able && (
          <Button disabled={!ready || sending !== undefined} onClick={() => void add()}>
            <ListPlus aria-hidden />{" "}
            {sending
              ? "Ajout…"
              : ready
                ? `Ajouter ${ready.rows.length === 1 ? "la ligne" : `les ${formatCount(ready.rows.length)} lignes`}`
                : "Ajouter les lignes"}
          </Button>
        )}
      </div>
    </DialogShell>
  );
}
