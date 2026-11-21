/** An issue of a schema, as zod gives it: where it is, and what it says. */
interface Issue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

/** The path of an issue as a form names its field: `name`, `applications.0.slug`. */
const joined = (path: readonly PropertyKey[]) => path.map(String).join(".");

/**
 * What a form refused, by field: the first message of each. A field is named by the path of its
 * issue, or by what `keyOf` makes of it (an application by its draft rather than its index).
 */
export function fieldErrors(
  issues: readonly Issue[],
  keyOf: (path: readonly PropertyKey[]) => string = joined,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    errors[keyOf(issue.path)] ??= issue.message;
  }
  return errors;
}
