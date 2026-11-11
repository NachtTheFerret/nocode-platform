import { Button } from "#src/components/ui/button";

/**
 * A page of the project with no run: for these filters (with the way to remove them), past the
 * last older run, or none yet. Never said of runs kept behind the pill.
 */
export function RunsEmpty({
  filtered,
  older,
  onClear,
}: {
  filtered: boolean;
  /** A page of older runs. */
  older: boolean;
  onClear: () => void;
}) {
  return (
    <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
      {filtered ? (
        <>
          Aucun run avec ces filtres.{" "}
          {/* A word of the sentence, on its line, with a target of its own around it. */}
          <Button
            variant="link"
            onClick={onClear}
            className="hit-area h-auto p-0 align-baseline underline hover:text-primary/80 pointer-coarse:h-auto"
          >
            Retirer les filtres
          </Button>
        </>
      ) : older ? (
        "Plus aucun run plus ancien."
      ) : (
        "Aucun run pour l'instant : ils apparaîtront ici dès que l'application en lancera."
      )}
    </div>
  );
}
