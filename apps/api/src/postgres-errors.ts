// What Postgres says when it refuses a statement, as Drizzle passes it on: its error under
// `cause`, with the code and the constraint of the refusal.

/** Postgres refuses a row that a unique index already has. */
const UNIQUE_VIOLATION = "23505";
/** Postgres refuses a row whose parent is not there. */
const FOREIGN_KEY_VIOLATION = "23503";
/** Postgres refuses a row a check constraint refuses. */
const CHECK_VIOLATION = "23514";

/** The code of the error Postgres refused a statement with, under the error of Drizzle. */
function pgCode(error: unknown) {
  return (error as { cause?: { code?: string } } | null | undefined)?.cause?.code;
}

/** The unique index or the constraint Postgres refused a statement on. */
function pgConstraint(error: unknown) {
  return (error as { cause?: { constraint?: string } } | null | undefined)?.cause?.constraint;
}

/** A row a unique index already has: on `index` when it is given, on any otherwise. */
export function isUniqueViolation(error: unknown, index?: string) {
  return (
    pgCode(error) === UNIQUE_VIOLATION && (index === undefined || pgConstraint(error) === index)
  );
}

/** A row whose parent is not there (deleted meanwhile). */
export function isForeignKeyViolation(error: unknown) {
  return pgCode(error) === FOREIGN_KEY_VIOLATION;
}

/** A row the check constraint `constraint` refuses. */
export function isCheckViolation(error: unknown, constraint: string) {
  return pgCode(error) === CHECK_VIOLATION && pgConstraint(error) === constraint;
}
