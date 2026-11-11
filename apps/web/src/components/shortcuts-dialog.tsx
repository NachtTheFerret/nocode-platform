import { Dialog } from "@base-ui/react/dialog";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";

import { Button } from "#src/components/ui/button";
import { keyLabel, KEYMAP, KEYMAP_GROUPS } from "#src/lib/keymap";
import { usePreferences } from "#src/lib/preferences";

/** Every shortcut of the app, from the one keymap. */
export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { shortcuts } = usePreferences();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Viewport className="fixed inset-0 z-50 grid place-items-center px-2">
          <Dialog.Popup className="w-full max-w-lg rounded-xl border bg-popover p-5 text-popover-foreground shadow-2xl">
            <div className="flex items-center justify-between">
              <Dialog.Title className="text-base font-semibold">Raccourcis clavier</Dialog.Title>
              <Dialog.Close render={<Button variant="ghost" size="icon-sm" aria-label="Fermer" />}>
                <X aria-hidden />
              </Dialog.Close>
            </div>
            {!shortcuts && (
              <p className="mt-2 text-sm text-status-waiting">
                Les raccourcis à une touche sont désactivés dans les{" "}
                <Link
                  to="/settings"
                  className="underline underline-offset-4"
                  onClick={() => onOpenChange(false)}
                >
                  réglages
                </Link>
                .
              </p>
            )}
            {KEYMAP_GROUPS.map((group) => (
              <section key={group.title} className="mt-4">
                <h2 className="mb-1 text-xs font-medium tracking-wider text-muted-foreground uppercase">
                  {group.title}
                </h2>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                  {group.keys.map((name) => (
                    <div key={name} className="contents">
                      <dt>
                        <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs whitespace-nowrap">
                          {keyLabel(KEYMAP[name].keys)}
                        </kbd>
                      </dt>
                      <dd className="text-muted-foreground">{KEYMAP[name].label}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
