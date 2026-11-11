import { useSyncExternalStore } from "react";

// The few places that render another tree by the width of the screen, not only another layout:
// read synchronously, so that the first paint is already the right one. Inside a page, layouts
// follow their container (`@container`), not these.

/** From `lg`: the persistent sidebar. */
export const WIDE = "(width >= 64rem)";
/** Below `md`: a phone, cards rather than tables, no side pane. */
export const PHONE = "(width < 48rem)";

export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (onChange) => {
      const list = matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => matchMedia(query).matches,
  );
}

export const usePhone = () => useMediaQuery(PHONE);
export const useWide = () => useMediaQuery(WIDE);
