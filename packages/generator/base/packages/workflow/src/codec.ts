/** What a jsonb column holds. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const TAG = "$wf";

// What jsonb cannot store: a NUL character, a lone surrogate. `assertStorable` refuses a value
// that holds one here rather than in Postgres, where it would look like a failure of the engine,
// and replay for ever, when it is a failure of the code that produced the value. `storableText`
// replaces them in the text of a failure, which must always be writable.

function assertStorable(text: string) {
  if (text.includes("\0") || !text.isWellFormed()) {
    throw new Error("A text holds a NUL character or a lone surrogate: jsonb cannot store it");
  }
}

export function storableText(text: string) {
  return text.replaceAll("\0", "�").toWellFormed();
}

function encodeObject(value: Record<string, unknown>) {
  const entries: Record<string, Json> = {};
  for (const [key, item] of Object.entries(value)) {
    // As JSON does.
    if (item !== undefined && typeof item !== "function" && typeof item !== "symbol") {
      assertStorable(key);
      entries[key] = encode(item);
    }
  }
  return entries;
}

/**
 * What a value becomes in the journal. Plain JSON stays as it is; `Date`, `BigInt` and `undefined`
 * are tagged, as a replay must give back what the first execution saw, and an object that has
 * the key of the tag is escaped, so that it is never read as one.
 */
export function encode(value: unknown): Json {
  switch (typeof value) {
    case "undefined":
    case "function":
    case "symbol":
      return { [TAG]: "undefined" };
    case "bigint":
      return { [TAG]: "bigint", value: value.toString() };
    case "number":
      return Number.isFinite(value) ? value : null;
    case "string":
      assertStorable(value);
      return value;
    case "boolean":
      return value;
    default:
  }
  if (value === null) {
    return null;
  }
  if (value instanceof Date) {
    return { [TAG]: "date", value: Number.isNaN(value.getTime()) ? null : value.toISOString() };
  }
  if (Array.isArray(value)) {
    return value.map((item) => encode(item));
  }
  const object = value as Record<string, unknown>;
  if (typeof object.toJSON === "function") {
    return encode((object.toJSON as () => unknown).call(object));
  }
  const entries = encodeObject(object);
  return TAG in entries ? { [TAG]: "object", value: entries } : entries;
}

function decodeEntries(entries: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(entries).map(([key, item]) => [key, decode(item)]));
}

/** The value a replay returns, and the first execution too: both see the same thing. */
export function decode(stored: unknown): unknown {
  if (stored === null || typeof stored !== "object") {
    return stored;
  }
  if (Array.isArray(stored)) {
    return stored.map((item) => decode(item));
  }
  const record = stored as Record<string, unknown>;
  switch (record[TAG]) {
    case "undefined":
      return undefined;
    case "bigint":
      return BigInt(record.value as string);
    case "date":
      return new Date((record.value as string | null) ?? Number.NaN);
    case "object":
      return decodeEntries(record.value as Record<string, unknown>);
    default:
      return decodeEntries(record);
  }
}

function readableEntries(entries: Record<string, unknown>): Json {
  return Object.fromEntries(Object.entries(entries).map(([key, item]) => [key, readable(item)]));
}

/**
 * A value of the journal as plain JSON, for whoever reads it from outside: a date as its ISO
 * string, a bigint as its digits, `undefined` as null. Unlike `decode`, nothing that only this
 * engine can read.
 */
export function readable(stored: unknown): Json {
  if (stored === null || typeof stored !== "object") {
    return stored as Json;
  }
  if (Array.isArray(stored)) {
    return stored.map((item) => readable(item));
  }
  const record = stored as Record<string, unknown>;
  switch (record[TAG]) {
    case "undefined":
      return null;
    case "bigint":
    case "date":
      return (record.value as string | null) ?? null;
    case "object":
      return readableEntries(record.value as Record<string, unknown>);
    default:
      return readableEntries(record);
  }
}

/** The size of a value in the journal, in bytes. */
export function encodedSize(encoded: Json) {
  return Buffer.byteLength(JSON.stringify(encoded), "utf8");
}
