import { z } from "zod";

import { eventName, type Fields, fieldsSchema, identifier, slug } from "./fields";
import { type Value, valueSchema } from "./values";

const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/;
const DURATION_UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
/** The longest the engine waits, as it says: Postgres cannot add much more to a date. */
const MAX_DURATION_MS = 100 * 365 * 86_400_000;

const durationSchema = z
  .string()
  .regex(DURATION, "Expected a duration such as 300ms, 5s, 2h")
  .refine((duration) => {
    const match = DURATION.exec(duration);
    const unit = DURATION_UNITS[match?.[2] as keyof typeof DURATION_UNITS];
    return !match || Number(match[1]) * unit <= MAX_DURATION_MS;
  }, "Expected a duration of 36500d (100 years) at most");

const failureStatus = z.int().min(400).max(599);

export interface Retry {
  attempts: number;
  backoff?: string;
}

export type OnFailure = { action: "fail" } | { action: "skip"; value: Value };

export interface Undo {
  steps: Step[];
  attempts?: number;
  backoff?: string;
}

interface Base {
  /** Stable: the journal and the versions depend on it. `label` is what the editor shows. */
  id: string;
  label?: string;
}

/** What may be retried, skipped or undone: an operation with an effect. */
interface Effect extends Base {
  retry?: Retry;
  on_failure?: OnFailure;
  undo?: Undo;
}

type Comparison = { gte: Value } | { gt: Value } | { lte: Value } | { lt: Value } | { ne: Value };
type Where = Record<string, Value | Comparison>;
type Assignment = Value | { increment: Value } | { decrement: Value };

export type Step =
  | (Effect & { op: "db.get"; table: string; where: Where; or_fail?: OrFail })
  | (Effect & { op: "db.insert"; table: string; values: Record<string, Value> })
  | (Effect & { op: "db.update"; table: string; where: Where; set: Record<string, Assignment> })
  | (Effect & {
      op: "http.request";
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      url: Value;
      headers?: Record<string, Value>;
      body?: Value;
    })
  | (Effect & { op: "transaction"; steps: Step[] })
  | (Effect & { op: "code"; code: string; output?: Fields })
  | (Effect & { op: "custom"; block: string; input: Record<string, Value> })
  | (Base & { op: "if"; cond: Value; then: Step[]; else?: Step[] })
  | (Base & { op: "loop"; items: Value; as: string; steps: Step[] })
  | (Base & { op: "try"; steps: Step[]; catch?: Step[]; finally?: Step[] })
  | (Base & { op: "rollback"; scope?: "block" | "run" })
  | (Base & { op: "fail"; status: number; message?: Value })
  | (Base & { op: "emit"; event: string; payload: Record<string, Value> })
  | (Base & { op: "sleep"; duration: string })
  | (Base & {
      op: "wait_for";
      event: string;
      match?: Record<string, Value>;
      timeout: string;
    });

export interface OrFail {
  status: number;
  message?: string;
}

/** Any step, nested in the blocks of another. */
export const stepSchema: z.ZodType<Step> = z.lazy(() =>
  z.discriminatedUnion("op", [
    z.strictObject({
      ...effect,
      op: z.literal("db.get"),
      table: identifier,
      where,
      or_fail: orFail.optional(),
    }),
    z.strictObject({ ...effect, op: z.literal("db.insert"), table: identifier, values: settings }),
    z.strictObject({
      ...effect,
      op: z.literal("db.update"),
      table: identifier,
      where,
      set: z
        .record(identifier, assignment)
        .refine((set) => Object.keys(set).length > 0, "Expected something to set"),
    }),
    z.strictObject({
      ...effect,
      op: z.literal("http.request"),
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
      url: valueSchema,
      headers: settings.optional(),
      body: valueSchema.optional(),
    }),
    z.strictObject({ ...effect, op: z.literal("transaction"), steps: stepsSchema }),
    z.strictObject({
      ...effect,
      op: z.literal("code"),
      code: z.string().min(1),
      output: fieldsSchema.optional(),
    }),
    z.strictObject({ ...effect, op: z.literal("custom"), block: slug, input: settings }),
    z.strictObject({
      ...base,
      op: z.literal("if"),
      cond: valueSchema,
      // oxlint-disable-next-line unicorn/no-thenable -- a key of the format, holding an array
      then: stepsSchema,
      else: stepsSchema.optional(),
    }),
    z.strictObject({
      ...base,
      op: z.literal("loop"),
      items: valueSchema,
      as: identifier,
      steps: stepsSchema,
    }),
    z.strictObject({
      ...base,
      op: z.literal("try"),
      steps: stepsSchema,
      catch: stepsSchema.optional(),
      finally: stepsSchema.optional(),
    }),
    z.strictObject({
      ...base,
      op: z.literal("rollback"),
      scope: z.enum(["block", "run"]).optional(),
    }),
    z.strictObject({
      ...base,
      op: z.literal("fail"),
      status: failureStatus,
      message: valueSchema.optional(),
    }),
    z.strictObject({ ...base, op: z.literal("emit"), event: eventName, payload: settings }),
    z.strictObject({ ...base, op: z.literal("sleep"), duration: durationSchema }),
    z.strictObject({
      ...base,
      op: z.literal("wait_for"),
      event: eventName,
      match: settings.optional(),
      timeout: durationSchema,
    }),
  ]),
);

export const stepsSchema = z.array(stepSchema);

const base = { id: identifier, label: z.string().optional() };

const settings = z.record(z.string(), valueSchema);

const retry = z.strictObject({
  attempts: z.int().min(1),
  backoff: durationSchema.optional(),
});

const onFailure = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("fail") }),
  z.strictObject({ action: z.literal("skip"), value: valueSchema }),
]);

const undo = z.strictObject({
  steps: stepsSchema,
  attempts: z.int().min(1).optional(),
  backoff: durationSchema.optional(),
});

const effect = {
  ...base,
  retry: retry.optional(),
  on_failure: onFailure.optional(),
  undo: undo.optional(),
};

const orFail = z.strictObject({ status: failureStatus, message: z.string().optional() });

// Compared by Postgres, in the statement: an expression, run in TypeScript, could not decide
// between two concurrent writes.
const comparison = z.union([
  z.strictObject({ gte: valueSchema }),
  z.strictObject({ gt: valueSchema }),
  z.strictObject({ lte: valueSchema }),
  z.strictObject({ lt: valueSchema }),
  z.strictObject({ ne: valueSchema }),
]);

/** A literal that holds one of `keys` is a mistyped operator, which the generator would misread. */
const literalWithout = (keys: string[], error: string, abort = false) =>
  valueSchema.refine(
    (value) =>
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      !keys.some((key) => key in value),
    { error, abort },
  );

// Not aborted: `{ gte, lte }` fails every option, and only this one says why.
const where = z.record(
  identifier,
  z.union([
    comparison,
    literalWithout(
      ["gte", "gt", "lte", "lt", "ne"],
      "One comparison alone: gte, gt, lte, lt or ne",
    ),
  ]),
);

// Aborted: the operator's own option then says which key is one too many.
const assignment = z.union([
  z.strictObject({ increment: valueSchema }),
  z.strictObject({ decrement: valueSchema }),
  literalWithout(["increment", "decrement"], "One of increment or decrement, alone", true),
]);
