/** What a jsonb column holds. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const TAG = "$wf";

function isRecord(value: object): value is Record<string, unknown> {
  return !Array.isArray(value);
}

function encodeObject(value: Record<string, unknown>) {
  const entries: Record<string, Json> = {};
  for (const [key, item] of Object.entries(value)) {
    // As JSON does.
    if (item !== undefined && typeof item !== "function" && typeof item !== "symbol") {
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
  if (!isRecord(stored)) {
    return stored;
  }
  switch (stored[TAG]) {
    case "undefined":
      return undefined;
    case "bigint":
      return BigInt(stored.value as string);
    case "date":
      return new Date((stored.value as string | null) ?? Number.NaN);
    case "object":
      return decodeEntries(stored.value as Record<string, unknown>);
    default:
      return decodeEntries(stored);
  }
}

/** The size of a value in the journal, in bytes. */
export function encodedSize(encoded: Json) {
  return Buffer.byteLength(JSON.stringify(encoded), "utf8");
}
