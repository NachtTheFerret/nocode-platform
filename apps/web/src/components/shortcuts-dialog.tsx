import { Dialog } from "@base-ui/react/dialog";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { Fragment, useRef } from "react";
import { Trans, useTranslation } from "react-i18next";

import { DialogShell } from "#src/components/ui/dialog";
import { IconButton } from "#src/components/ui/icon-button";
import { Kbd } from "#src/components/ui/kbd";
import { sentenceLink } from "#src/components/ui/text-link";
import { keyLabel, KEYMAP, KEYMAP_GROUPS } from "#src/lib/keymap";
import { usePreference } from "#src/lib/preferences";

/**
 * The keys of a shortcut as they are pressed, one chip each, « puis » between those of a sequence.
 * A letter pressed alone is written as it is typed, « j »; with Ctrl, as on the key, « Ctrl K ».
 */
function Keys({ keys }: { keys: string }) {
  const { t } = useTranslation("shell");
  const chords = keys.split(" ");
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {chords.map((chord, index) => {
        const label = keyLabel(chord);
        return (
          <Fragment key={index}>
            {index > 0 && (
              <span className="text-xs text-muted-foreground">{t("shortcuts.then")}</span>
            )}
            <Kbd>{/^[A-Z]$/.test(label) ? label.toLowerCase() : label}</Kbd>
          </Fragment>
        );
      })}
    </span>
  );
}

/** Every shortcut of the app, from the one keymap. */
export function ShortcutsDialog({
  open,
  onOpenChange,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where the focus goes when it closes. */
  finalFocus?: () => HTMLElement | boolean;
}) {
  const { t } = useTranslation(["shell", "common"]);
  const shortcuts = usePreference((preferences) => preferences.shortcuts);
  // A sheet to read: it opens with the focus on its title, which a screen reader reads, and no
  // ring on its close button until Tab brings the focus there.
  const title = useRef<HTMLHeadingElement>(null);
  return (
    // Taller than a phone held sideways: it scrolls inside, never the page behind it. 48rem at
    // most: its entrance (a scale of 0.97) moves its edges by a hint, never more than 24 px.
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      initialFocus={title}
      finalFocus={finalFocus}
      viewportClassName="px-4"
      className="max-h-[min(calc(100dvh-2rem),48rem)] max-w-lg overflow-y-auto overscroll-contain p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <Dialog.Title ref={title} tabIndex={-1} className="text-base font-semibold outline-none">
          {t("shortcuts.title")}
        </Dialog.Title>
        <Dialog.Close render={<IconButton size="icon-sm" label={t("common:actions.close")} />}>
          <X aria-hidden />
        </Dialog.Close>
      </div>
      {!shortcuts && (
        <p className="mt-2 text-sm text-status-waiting">
          <Trans
            t={t}
            i18nKey="shortcuts.off"
            components={{
              link: (
                <Link to="/settings" className={sentenceLink} onClick={() => onOpenChange(false)} />
              ),
            }}
          />
        </p>
      )}
      {KEYMAP_GROUPS.map((group) => (
        <section key={group.name} className="mt-4">
          <h2 className="mb-1.5 text-xs font-medium tracking-wider text-muted-foreground uppercase">
            {t(`shortcuts.groups.${group.name}`)}
          </h2>
          {/* One width for the keys of every group: the descriptions start at one place. */}
          <dl className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-sm">
            {group.keys.map((name) => (
              <div key={name} className="contents">
                <dt>
                  <Keys keys={KEYMAP[name].keys} />
                </dt>
                <dd className="text-muted-foreground">{t(`shortcuts.names.${name}`)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </DialogShell>
  );
}
