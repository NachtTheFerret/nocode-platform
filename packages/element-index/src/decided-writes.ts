import type { SyntaxNode } from "@lezer/common";

import {
  awaited,
  boundBy,
  children,
  findAll,
  ifBranches,
  initializerOf,
  readsName,
  returnedValue,
  type Source,
} from "./syntax";
import type { DbOperation, DecidedWrite, OutlineNode, Reference } from "./types";
import type { ClassInfo } from "./workflow";

// What two runs get wrong together (ADR 0031, K19): a workflow reads a table, decides on what it
// read, then writes that table. Both runs read before either writes, so both decide the same. The
// reader follows the names what it read is given, from a step to the next, up to the conditions
// that let the write happen. What it does not follow (a step of another file, a query written as
// code), it says nothing of.

interface Span {
  from: number;
  to: number;
}

/** A query at its place in a body: itself in the method of a step, the call of its step in `run`. */
interface Query {
  at: Span;
  database: DbOperation;
}

/** What a name holds of a table. */
interface Read {
  table: Reference;
  /** The columns the rows read were told by: `eq(clients.email, email)`. */
  by: string[];
  /** The rows themselves, as the query gave them: what is empty when there is none. */
  rows: boolean;
}

/**
 * What is known of the rows read where a write happens: there are none, there are some, or what
 * they hold (a status, a total) was looked at.
 */
type Known = "absent" | "present" | "value";

interface Decision {
  reads: Read[];
  /** The columns the condition looks at: `row.status`. */
  columns: string[];
  /** What is known in each of its branches. */
  inside: { span: Span; known: Known }[];
  /** What is known after it, when a branch of it leaves; `fails`: by a failure, not a return. */
  after?: { from: number; known: Known; fails: boolean };
}

const contains = (outer: Span, inner: Span) => inner.from >= outer.from && inner.to <= outer.to;

const other = (known: Known): Known =>
  known === "value" ? known : known === "absent" ? "present" : "absent";

const sameTable = (a: Reference, b: Reference) => a.local === b.local && a.from === b.from;

const isWrite = ({ operation }: DbOperation) =>
  operation === "insert" || operation === "update" || operation === "delete";

/** The columns a query compares, each with its operator; none for a `where` written as code. */
function comparisons(database: DbOperation) {
  const { where } = database;
  if (!where || !("conditions" in where)) return [];
  return where.conditions.flatMap((condition) =>
    "column" in condition ? [condition] : condition.conditions,
  );
}

const readOf = (database: DbOperation): Read => ({
  table: database.table,
  by:
    database.where && "conditions" in database.where && database.where.connective === "and"
      ? comparisons(database).flatMap((condition) =>
          condition.operator === "eq" ? [condition.column] : [],
        )
      : [],
  rows: database.operation === "read" || database.operation === "list",
});

/** How a branch leaves the code around it, by its last statement. */
function leaves(branch: SyntaxNode | undefined) {
  const last = branch?.name === "Block" ? children(branch).at(-1) : branch;
  if (last?.name === "ThrowStatement") return "fails";
  return ["ReturnStatement", "ContinueStatement", "BreakStatement"].includes(last?.name ?? "")
    ? "returns"
    : undefined;
}

/**
 * The decisions a body takes on what its queries read, and the rows its names hold. `computed`: the
 * calls it waits for that only work out what they are given, the steps of code.
 */
function read(
  body: SyntaxNode,
  queries: readonly Query[],
  source: Source,
  computed: readonly Span[] = [],
) {
  const names = new Map<string, Read[]>();
  // What a service answers about a row is not what the table holds: what is passed to a call that
  // is waited for stops there.
  const apart = findAll(body, ({ name }) => name === "AwaitExpression").filter(
    (wait) => !computed.some((call) => contains(wait, call)),
  );
  /** What a piece of code reads: the queries in it, and the names that hold what one read. */
  const readsIn = (node: SyntaxNode): Read[] => [
    ...queries.flatMap((query) =>
      contains(node, query.at) && !isWrite(query.database) ? [readOf(query.database)] : [],
    ),
    ...findAll(node, readsName)
      .filter((name) => !apart.some((wait) => contains(wait, name)))
      .flatMap((name) => names.get(source.of(name)) ?? []),
  ];

  for (const node of findAll(
    body,
    ({ name }) => name === "VariableDeclaration" || name === "AssignmentExpression",
  )) {
    const declared = node.name === "VariableDeclaration";
    const value = awaited(declared ? initializerOf(node) : node.lastChild);
    if (!value) continue;
    const reads = readsIn(value);
    if (reads.length === 0) continue;
    // As given: the query itself, or a name that has its rows. Worked out of them, a value.
    const given =
      queries.some((query) => query.at.to === value.to) ||
      value.name === "VariableName" ||
      (value.name === "MemberExpression" && /^\w+\[\d+\]$/.test(source.of(value)));
    const target = node.firstChild;
    const bound = declared
      ? boundBy(node).map((name) => source.of(name))
      : target?.name === "VariableName"
        ? [source.of(target)]
        : [];
    // `const { total } = row`: what a row holds, not the row.
    const whole = !declared || node.getChild("ObjectPattern") === null;
    for (const name of bound) {
      names.set(
        name,
        reads.map((each) => ({ ...each, rows: each.rows && given && whole })),
      );
    }
  }

  const holdsRows = (node: SyntaxNode) =>
    node.name === "VariableName" &&
    (names.get(source.of(node))?.every(({ rows }) => rows) ?? false);

  /** `rows.length`. */
  const isLength = (node: SyntaxNode) =>
    node.name === "MemberExpression" &&
    node.firstChild !== null &&
    holdsRows(node.firstChild) &&
    node.lastChild !== null &&
    source.of(node.lastChild) === "length";

  /** What a condition that holds says of the rows read. */
  function knownBy(node: SyntaxNode | undefined | null): Known {
    if (!node) return "value";
    const [first, operator, second] = children(node);
    switch (node.name) {
      case "ParenthesizedExpression":
        return knownBy(first);
      case "VariableName":
        return holdsRows(node) ? "present" : "value";
      case "MemberExpression":
        return isLength(node) ? "present" : "value";
      case "UnaryExpression":
        return first && source.of(first) === "!" ? other(knownBy(operator)) : "value";
      case "BinaryExpression": {
        if (!first || !operator || !second) return "value";
        const op = source.of(operator);
        if (op === "&&" || op === "||") {
          const sides = knownBy(first);
          return sides === knownBy(second) ? sides : "value";
        }
        const compared = source.of(second);
        if (isLength(first) || holdsRows(first)) {
          const said = `${op} ${compared}`;
          if (isLength(first)) {
            if (/^(?:={2,3} 0|< 1)$/.test(said)) return "absent";
            if (/^(?:!={1,2} 0|> 0|>= 1)$/.test(said)) return "present";
          } else {
            if (/^={2,3} (?:null|undefined)$/.test(said)) return "absent";
            if (/^!={1,2} (?:null|undefined)$/.test(said)) return "present";
          }
        }
        return "value";
      }
      default:
        return "value";
    }
  }

  const decisions = findAll(body, ({ name }) => name === "IfStatement").flatMap(
    (node): Decision[] => {
      const { test, thenBranch, elseBranch } = ifBranches(node);
      const reads = test ? readsIn(test) : [];
      if (!test || reads.length === 0) return [];
      const known = knownBy(test);
      const [then, otherwise] = [leaves(thenBranch), leaves(elseBranch)];
      const left = then ?? otherwise;
      return [
        {
          reads,
          columns: findAll(test, ({ name }) => name === "MemberExpression").flatMap((member) => {
            const property = member.lastChild;
            return property?.name === "PropertyName" && member.firstChild?.name === "VariableName"
              ? [source.of(property)]
              : [];
          }),
          inside: [
            ...(thenBranch ? [{ span: thenBranch, known }] : []),
            ...(elseBranch ? [{ span: elseBranch, known: other(known) }] : []),
          ],
          ...(left === undefined || (then && otherwise)
            ? {}
            : {
                after: {
                  from: node.to,
                  known: then ? other(known) : known,
                  fails: left === "fails",
                },
              }),
        },
      ];
    },
  );
  return { decisions, holdsRows };
}

/** The writes a decision lets happen that two runs would both make. */
function racing(write: Query, decisions: readonly Decision[]): DecidedWrite[] {
  const { database } = write;
  return decisions.flatMap((decision) => {
    const reads = decision.reads.filter(({ table }) => sameTable(table, database.table));
    if (reads.length === 0) return [];
    const known =
      decision.inside.find(({ span }) => contains(span, write.at))?.known ??
      (decision.after && write.at.from >= decision.after.from ? decision.after.known : undefined);
    // A row that is there is still there a moment after: « read it, 404 without it, change it ».
    if (known === undefined || known === "present") return [];
    if (database.operation !== "insert") {
      if (known === "absent") return [];
      // `where status = 'free'`: the write looks again at what was decided on.
      const again = new Set(comparisons(database).map(({ column }) => column));
      if (decision.columns.length > 0 && decision.columns.every((column) => again.has(column))) {
        return [];
      }
    }
    return [
      {
        table: database.table,
        operation: database.operation as DecidedWrite["operation"],
        at: database.at,
        // Told by a column no two rows share, the second insert is refused by the database.
        ...(known === "absent" ? { absentBy: [...new Set(reads.flatMap(({ by }) => by))] } : {}),
      },
    ];
  });
}

/** The steps `run` calls, however deep, without those that undo. */
function stepsOf(outline: readonly OutlineNode[]): Extract<OutlineNode, { kind: "step" }>[] {
  return outline.flatMap((node) => {
    switch (node.kind) {
      case "step":
        return [node];
      case "try":
        return stepsOf([...node.try, ...node.catch, ...node.finally]);
      case "if":
        return stepsOf([...node.checks, ...node.whenTrue, ...node.whenFalse]);
      case "for":
      case "group":
        return stepsOf(node.body);
      default:
        return [];
    }
  });
}

/**
 * The writes of a workflow that depend on what it read of the same table before, in one of its
 * steps or across them: two runs at the same time would both make them. Each place once.
 */
export function decidedWrites(
  run: SyntaxNode,
  outline: readonly OutlineNode[],
  klass: ClassInfo,
  source: Source,
): DecidedWrite[] {
  const found: DecidedWrite[] = [];
  const inRun: Query[] = [];
  /** What a step decides by itself, and fails on: known where it is called. */
  const failed: Decision[] = [];
  const computed: Span[] = [];
  for (const step of stepsOf(outline)) {
    const queries = step.database
      ? [step.database]
      : (step.actions ?? []).flatMap((action) =>
          action.kind === "database" ? [action.database] : [],
        );
    if (step.does === "code" && !step.actions?.some(({ kind }) => kind === "http")) {
      if (queries.length === 0) computed.push(step.at);
    }
    if (queries.length === 0 || !step.method) continue;
    const { from } = step.method;
    const method = [...klass.steps.values()].find(({ node }) => node.from === from);
    if (!method?.body) continue;
    const own = queries.map((database) => ({ at: database.at, database }));
    const { decisions, holdsRows } = read(method.body, own, source);
    for (const query of own) {
      if (isWrite(query.database)) found.push(...racing(query, decisions));
    }
    for (const { reads, columns, after } of decisions) {
      if (after?.fails) {
        failed.push({ reads, columns, inside: [], after: { ...after, from: step.at.to } });
      }
    }
    // What the step gives is the rows it read, or a value it worked out of them.
    const gives = findAll(method.body, ({ name }) => name === "ReturnStatement").every((node) => {
      const value = returnedValue(node);
      const [first, operator] = value?.name === "BinaryExpression" ? children(value) : [];
      const rows = first && operator && source.of(operator) === "??" ? first : value;
      return !rows || holdsRows(rows) || /^(?:null|undefined)$/.test(source.of(rows));
    });
    for (const { database } of own) {
      inRun.push({
        at: step.at,
        database: gives || isWrite(database) ? database : { ...database, operation: "count" },
      });
    }
  }
  const decisions = [...read(run, inRun, source, computed).decisions, ...failed];
  for (const query of inRun) {
    if (isWrite(query.database)) found.push(...racing(query, decisions));
  }
  return found.filter(
    (write, index) => found.findIndex((same) => same.at.from === write.at.from) === index,
  );
}
