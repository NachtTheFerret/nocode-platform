import type { ColumnRename } from "@repo/schemas";

/** Renames made one after the other, as one each: `a` to `b`, then `b` to `c`, is `a` to `c`. */
export function composeRenames(
  known: readonly ColumnRename[],
  added: readonly ColumnRename[],
): ColumnRename[] {
  return added
    .reduce<ColumnRename[]>(
      (all, { table, from, to }) => {
        const at = all.findIndex((rename) => rename.table === table && rename.to === from);
        return at < 0
          ? [...all, { table, from, to }]
          : all.with(at, { table, from: all[at]!.from, to });
      },
      [...known],
    )
    .filter(({ from, to }) => from !== to);
}
