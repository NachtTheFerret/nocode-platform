import { ArrowLeft, ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "#src/components/ui/button";
import { cn } from "#src/lib/utils";

/**
 * The pages of the list, by cursor: back to the most recent, on to older runs. Two buttons of the
 * same width on a phone, side by side (one alone takes the row); a line from a tablet. Nothing when
 * there is no other page.
 */
export function RunsPager({
  onNewer,
  onOlder,
  note,
}: {
  onNewer?: (() => void) | undefined;
  onOlder?: (() => void) | undefined;
  /** Under the buttons: « Le direct ne relit que la première page. » */
  note?: string | undefined;
}) {
  const { t } = useTranslation("runs");
  if (!onNewer && !onOlder) {
    return null;
  }
  const alone = !onNewer || !onOlder;
  const button = cn("max-md:w-full", alone && "col-span-2");
  return (
    <nav
      aria-label={t("pager.label")}
      className="grid grid-cols-2 items-center gap-2 text-sm md:flex md:flex-wrap"
    >
      {onNewer && (
        <Button variant="outline" size="sm" onClick={onNewer} className={button}>
          <ArrowLeft aria-hidden /> {t("pager.newest")}
        </Button>
      )}
      {onOlder && (
        <Button variant="outline" size="sm" onClick={onOlder} className={button}>
          {t("pager.older")} <ArrowRight aria-hidden />
        </Button>
      )}
      {note && <span className="col-span-2 text-xs text-muted-foreground">{note}</span>}
    </nav>
  );
}
