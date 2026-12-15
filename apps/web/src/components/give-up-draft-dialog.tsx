import { Dialog } from "@base-ui/react/dialog";
import { Undo2 } from "lucide-react";
import { useTranslation, Trans } from "react-i18next";

import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";

/**
 * The red of a destructive button on a dialog, a little lighter in the dark theme, as the other
 * deletions have it: on the surface of a dialog, the usual tint leaves its text at 4.49:1.
 */
const onDialog = "dark:bg-destructive/15 dark:hover:bg-destructive/25";

/**
 * « Abandonner le brouillon » of a file, asked once: what was changed in it since the last commit
 * goes, and nothing brings it back. One click on the button beside the tabs of the pane lost a
 * whole draft (test of 2026-12-13).
 */
export function GiveUpDraftDialog({
  file,
  open,
  onOpenChange,
  onGiveUp,
}: {
  /** The name of the file, as the pane titles it. */
  file: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onGiveUp: () => void;
}) {
  const { t } = useTranslation("editor");
  return (
    <DialogShell
      alert
      open={open}
      onOpenChange={onOpenChange}
      className="flex w-[min(calc(100vw-2rem),28rem)] flex-col gap-3 p-5"
    >
      <Dialog.Title className="text-base font-semibold">
        <Trans
          t={t}
          i18nKey="drafts.discardTitle"
          values={{ file }}
          components={{ code: <span className="font-mono" /> }}
        />
      </Dialog.Title>
      <Dialog.Description className="text-sm">{t("drafts.discardHint")}</Dialog.Description>
      <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        <Dialog.Close render={<Button variant="ghost" />}>{t("drafts.keep")}</Dialog.Close>
        <Button
          variant="destructive"
          className={onDialog}
          onClick={() => {
            onOpenChange(false);
            onGiveUp();
          }}
        >
          <Undo2 aria-hidden /> {t("drafts.discardOne")}
        </Button>
      </div>
    </DialogShell>
  );
}
