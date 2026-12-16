/**
 * The answers drizzle-kit takes, in place of its prompt, when a change of the schema could be a
 * rename (`--hints`, drizzle-kit 1.0 RC), and the questions it leaves when it has none.
 */

/** What drizzle-kit may ask about, as it names them. */
export const MIGRATION_KINDS = [
  "schema",
  "role",
  "table",
  "enum",
  "sequence",
  "view",
  "column",
  "default",
  "policy",
  "check",
  "index",
  "unique",
  "primary_key",
  "foreign key",
] as const;

export type MigrationKind = (typeof MIGRATION_KINDS)[number];

/**
 * A name an answer may hold: a SQL name as the generator and most code write them. The answers
 * reach drizzle-kit as an argument its script gets through a shell, so nothing else is passed; a
 * thing with another name is answered on a developer's machine.
 */
export const HINT_NAME = /^[A-Za-z0-9_]{1,63}$/;

/** The schema, the table and the name of a thing, as many as its kind has. */
export type Entity = string[];

/** One answer: the new thing is the old one renamed, or a new one. */
export type MigrationHint =
  | { type: "rename"; kind: MigrationKind; from: Entity; to: Entity }
  | { type: "create"; kind: MigrationKind; entity: Entity };

/**
 * A question drizzle-kit left: is this new thing a rename, and of which of the things of its kind
 * gone? `from` lists them; an answer that is none of them makes it new, and drops them.
 */
export interface MigrationQuestion {
  kind: MigrationKind;
  entity: Entity;
  from: Entity[];
}

/**
 * Whether drizzle-kit stopped for want of answers: its report says so. Its code says 2, but pnpm,
 * which runs it in its package (`--filter`), ends with 1 whatever the code.
 */
export function stoppedForAnswers(output: string) {
  return /^missing_hints: \d+ unresolved/m.test(output);
}

/**
 * Whether drizzle-kit refused an answer: one that renames a thing that is not among those gone.
 * One about a thing it does not ask of is left aside, not refused.
 */
export function refusedAnswer(output: string) {
  return /^rename hint's `from` .* doesn't match any deleted/m.test(output);
}

/** The arguments that give drizzle-kit the answers: none when there is none. */
export function hintArguments(hints: readonly MigrationHint[] | undefined) {
  return hints && hints.length > 0 ? ["--hints", JSON.stringify(hints)] : [];
}

/**
 * The answer of `drizzle-kit generate --output json`, among what pnpm wrote around it: the last
 * line that holds one.
 */
export function readEnvelope(output: string): Record<string, unknown> | undefined {
  const lines = output.split("\n").reverse();
  for (const line of lines) {
    const start = line.indexOf('{"status"');
    if (start < 0) continue;
    try {
      const envelope: unknown = JSON.parse(line.slice(start));
      if (typeof envelope === "object" && envelope !== null && !Array.isArray(envelope)) {
        return envelope as Record<string, unknown>;
      }
    } catch {
      // Not the line: an earlier one may be.
    }
  }
  return undefined;
}

const isKind = (kind: unknown): kind is MigrationKind =>
  typeof kind === "string" && (MIGRATION_KINDS as readonly string[]).includes(kind);

const isEntity = (entity: unknown): entity is Entity =>
  Array.isArray(entity) &&
  entity.length >= 1 &&
  entity.length <= 3 &&
  entity.every((name) => typeof name === "string" && HINT_NAME.test(name));

/**
 * The rename-or-create questions of a `missing_hints` answer; undefined when it is another one,
 * or holds a question the editor cannot answer (a loss of data to confirm, a name an answer
 * would not take).
 */
export function unresolvedOf(envelope: Record<string, unknown> | undefined) {
  if (envelope?.status !== "missing_hints" || !Array.isArray(envelope.unresolved)) return undefined;
  const questions: { kind: MigrationKind; entity: Entity }[] = [];
  for (const item of envelope.unresolved as unknown[]) {
    if (typeof item !== "object" || item === null) return undefined;
    const { type, kind, entity } = item as Record<string, unknown>;
    if (type !== "rename_or_create" || !isKind(kind) || !isEntity(entity)) return undefined;
    questions.push({ kind, entity });
  }
  return questions.length > 0 ? questions : undefined;
}

/** The things an explained answer drops: a table, a column. */
function dropped(envelope: Record<string, unknown>) {
  const gone: { kind: MigrationKind; entity: unknown[] }[] = [];
  for (const statement of envelope.statements as unknown[]) {
    if (typeof statement !== "object" || statement === null) continue;
    const { type, table, column } = statement as {
      type?: unknown;
      table?: Record<string, unknown>;
      column?: Record<string, unknown>;
    };
    if (type === "drop_table" && table) {
      gone.push({ kind: "table", entity: [table.schema, table.name] });
    } else if (type === "drop_column" && column) {
      gone.push({ kind: "column", entity: [column.schema, column.table, column.name] });
    }
  }
  return gone;
}

/**
 * Each question with the things it may be a rename of: what drizzle-kit would drop if every new
 * thing were new (`explained`, a dry run with those answers), of its kind, a column in its own
 * table. drizzle-kit lists them only in its prompt. Kinds other than tables and columns get none:
 * a rename of those is answered on a developer's machine. Undefined when the dry run did not
 * answer, or named a thing an answer would not take.
 */
export function questionsOf(
  unresolved: { kind: MigrationKind; entity: Entity }[],
  explained: Record<string, unknown> | undefined,
): MigrationQuestion[] | undefined {
  if (explained?.status !== "ok" || !Array.isArray(explained.statements)) return undefined;
  const gone = dropped(explained);
  if (!gone.every((thing) => isEntity(thing.entity))) return undefined;
  return unresolved.map(({ kind, entity }) => ({
    kind,
    entity,
    from: gone
      .filter(
        (thing) =>
          thing.kind === kind &&
          (kind !== "column" || (thing.entity[0] === entity[0] && thing.entity[1] === entity[1])),
      )
      .map((thing) => thing.entity as Entity),
  }));
}

/** The answer « new » to each question: what the dry run that lists the things gone is given. */
export function asNew(question: { kind: MigrationKind; entity: Entity }): MigrationHint {
  return { type: "create", kind: question.kind, entity: question.entity };
}
