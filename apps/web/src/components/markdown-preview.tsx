import { useDeferredValue, useId } from "react";
import { useTranslation } from "react-i18next";

import { Markdown } from "#src/components/markdown";
import { cn } from "#src/lib/utils";

/**
 * The preview of a Markdown file (V3-fichier-ordinaire), drawn as that of a workflow's
 * documentation: what is typed shows as it is typed, a moment later in a long file. A stop of the
 * keyboard, which scrolls it: what it shows holds none.
 */
export function MarkdownPreview({ text, className }: { text: string; className?: string }) {
  const { t } = useTranslation("editor");
  const id = useId();
  const shown = useDeferredValue(text);
  return (
    <div
      role="region"
      aria-labelledby={id}
      tabIndex={0}
      data-scroll=""
      className={cn(
        "flex min-h-0 flex-col overflow-auto outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring",
        className,
      )}
    >
      <h2
        id={id}
        className="px-4 pt-3 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase"
      >
        {t("preview.title")}
      </h2>
      <div className="px-4 py-2">
        {shown.trim() === "" ? (
          <p className="text-sm text-muted-foreground">{t("preview.empty")}</p>
        ) : (
          // Its headings come under « Aperçu ».
          <Markdown source={shown} level={3} />
        )}
      </div>
    </div>
  );
}
