import type { ComponentProps } from "react";

import { Button } from "#src/components/ui/button";
import { ariaKeyShortcuts, keyLabel, KEYMAP } from "#src/lib/keymap";

/**
 * A button that shows only an icon: `label` is its name, for a screen reader and a tooltip. The
 * key of `shortcut`, read from the keymap, is in its tooltip (« Relire maintenant (R) ») and in
 * `aria-keyshortcuts`, not in its name. Its target is 24 px at least with a mouse and 44 px on a
 * touch screen, from the sizes of `Button`.
 */
export function IconButton({
  label,
  shortcut,
  title,
  variant = "ghost",
  size = "icon-xs",
  ...props
}: Omit<ComponentProps<typeof Button>, "aria-label" | "size"> & {
  label: string;
  shortcut?: keyof typeof KEYMAP;
  size?: "icon-xs" | "icon-sm" | "icon" | "icon-lg";
}) {
  return (
    <Button
      variant={variant}
      size={size}
      aria-label={label}
      aria-keyshortcuts={shortcut && ariaKeyShortcuts(KEYMAP[shortcut].keys)}
      title={title ?? (shortcut ? `${label} (${keyLabel(KEYMAP[shortcut].keys)})` : label)}
      {...props}
    />
  );
}
