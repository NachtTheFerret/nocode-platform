import type { ReactNode } from "react";

/**
 * What a sentence of the texts holds in the place of `<names/>`: `Trans` empties the children of
 * the elements it is given, not their properties.
 */
export function Shown({ what }: { what: ReactNode }) {
  return <>{what}</>;
}
