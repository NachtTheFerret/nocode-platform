import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { type ReactNode, useState } from "react";

import { cn } from "#src/lib/utils";

/** Closed by a pointer: a click outside, or on its close button (a key gives a click of detail 0). */
function byPointer(details: Dialog.Root.ChangeEventDetails) {
  return (
    details.reason === "outside-press" ||
    (details.reason === "close-press" &&
      details.event instanceof MouseEvent &&
      details.event.detail > 0)
  );
}

/**
 * A modal dialog of the app: its backdrop, its surface and its motion, in one place. It comes in
 * with a short fade and scale (a fade alone when the viewer asks for less motion). Closed from the
 * keyboard (Escape, Enter, a shortcut), it goes at once: Base UI keeps the focus in a closing popup
 * until it unmounts, and a key typed during a fade would land in it. Closed with a pointer, it
 * fades out. An `alert` asks before something that cannot be undone: a click outside does not close
 * it, and a screen reader says it is an alert.
 */
export function DialogShell({
  open,
  onOpenChange,
  alert = false,
  label,
  placement = "center",
  className,
  viewportClassName,
  initialFocus,
  finalFocus,
  children,
}: {
  open: boolean;
  /** Asked to open or close: by what, in `details.reason` (`close-press`, `escape-key`…). */
  onOpenChange: (open: boolean, details: Dialog.Root.ChangeEventDetails) => void;
  alert?: boolean;
  /** Its accessible name, when it has no `Dialog.Title`. */
  label?: string;
  /** In the middle of the screen, or high, for a palette whose height follows what it finds. */
  placement?: "center" | "top";
  className?: string;
  viewportClassName?: string;
  /** What takes the focus as it opens: by default, its first control. */
  initialFocus?: Dialog.Popup.Props["initialFocus"];
  finalFocus?: Dialog.Popup.Props["finalFocus"];
  children: ReactNode;
}) {
  const [pointerClose, setPointerClose] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setPointerClose(false);
    }
  }
  // `open` is already false while Base UI plays the exit: the entrance is never made instant.
  const instant = !open && !pointerClose ? "" : undefined;
  const change = (next: boolean, details: Dialog.Root.ChangeEventDetails) => {
    // Échap closes the list of a <select>, which the browser does not keep from the page: it does
    // not close the dialog too (gardening test of 2026-12-14, J5).
    if (
      !next &&
      details.reason === "escape-key" &&
      details.event.target instanceof HTMLSelectElement
    ) {
      return;
    }
    setPointerClose(!next && byPointer(details));
    onOpenChange(next, details);
  };
  const portal = (
    <Dialog.Portal>
      <Dialog.Backdrop
        data-instant={instant}
        className="fixed inset-0 z-50 bg-black/50 motion-backdrop"
      />
      <Dialog.Viewport
        className={cn(
          // It scrolls a dialog taller than the screen, whose last buttons were out of reach.
          "fixed inset-0 z-50 flex items-start justify-center overflow-y-auto px-2",
          // The small viewport: the place stays as the bars of a mobile browser come and go.
          placement === "top" ? "pt-[12svh] pb-4" : "py-4",
          viewportClassName,
        )}
      >
        <Dialog.Popup
          aria-label={label}
          data-instant={instant}
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          className={cn(
            "w-full motion-popup rounded-xl border bg-popover text-popover-foreground shadow-2xl outline-none",
            // In the middle by its margins, not by the viewport: taller than the screen, it starts
            // at its top, where `items-center` cut it above the screen.
            placement === "top" ? "origin-top" : "my-auto origin-center",
            className,
          )}
        >
          {children}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  );
  return alert ? (
    <AlertDialog.Root open={open} onOpenChange={change}>
      {portal}
    </AlertDialog.Root>
  ) : (
    <Dialog.Root open={open} onOpenChange={change}>
      {portal}
    </Dialog.Root>
  );
}
