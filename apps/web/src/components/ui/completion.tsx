import type { ReactNode } from "react";

import { COMPLETION_ICONS, COMPLETION_NAMES, type CompletionKind } from "#src/lib/completion-items";
import { cn } from "#src/lib/utils";

// What a list of propositions shows outside an editor of code, as the editor's own list does
// (codemirror-look.ts): what each proposition is, and what was typed of it.

/**
 * What a proposition of TypeScript is: its letter, in a chip of the colour its code has. The
 * letter is drawn, not written: the text of the proposition stays its name alone.
 */
export function KindChip({ kind }: { kind: CompletionKind }) {
  const { letter, color } = COMPLETION_ICONS[kind];
  const name = COMPLETION_NAMES[kind];
  return (
    <span
      title={name}
      aria-hidden
      data-letter={letter}
      style={{ color, backgroundColor: `color-mix(in oklch, ${color} 16%, transparent)` }}
      className="inline-flex size-[1.35em] shrink-0 items-center justify-center rounded-[4px] font-sans text-[0.75em] leading-none font-bold after:content-[attr(data-letter)]"
    />
  );
}

/** Lower case, without accents: `Échoué` reads as `echoue`, as the bars compare their words. */
const folded = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * A label with what was typed of it in the blue of a chosen row, the first place it holds it
 * (case and accents aside): the list says why each proposition is there.
 */
export function Matched({
  label,
  typed,
  className,
}: {
  label: string;
  typed: string;
  className?: string;
}): ReactNode {
  // An accent folded away keeps the length of the label: its letters line up with the typed ones.
  const plainLabel = folded(label);
  const plainTyped = folded(typed);
  const at =
    plainTyped === "" || plainLabel.length !== label.length ? -1 : plainLabel.indexOf(plainTyped);
  if (at < 0) return label;
  return (
    <>
      {label.slice(0, at)}
      <mark
        data-matched=""
        className={cn("bg-transparent font-bold text-selected-border", className)}
      >
        {label.slice(at, at + plainTyped.length)}
      </mark>
      {label.slice(at + plainTyped.length)}
    </>
  );
}
