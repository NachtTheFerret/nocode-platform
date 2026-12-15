import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";

// How the form of a row enters each column, by its type in Postgres as the admin API gives it
// (Drizzle's names: `boolean`, `date`, `timestamp(3) with time zone`, `time`…): a switch, a date,
// a date and time, a time. Any other type, and any value such a field cannot show, is its text.

/**
 * `instant` is a `timestamp with time zone`, a moment, read at this browser's hour; `timestamp`
 * has no zone, its digits read as they are written.
 */
export type ColumnKind = "boolean" | "date" | "instant" | "timestamp" | "time" | "text";

/** The kinds a field of the browser enters: a date, a date and time, a time. */
export type ClockKind = Exclude<ColumnKind, "boolean" | "text">;

export function kindOf(type: string): ColumnKind {
  if (type === "boolean") return "boolean";
  if (type === "date") return "date";
  const stamp = /^timestamp(?:\(\d\))?( with time zone| without time zone)?$/.exec(type);
  if (stamp) return stamp[1] === " with time zone" ? "instant" : "timestamp";
  // Not `time with time zone`: its offset has no place in the field of a time.
  if (/^time(?:\(\d\))?(?: without time zone)?$/.test(type)) return "time";
  return "text";
}

/** A column that holds a number: an `integer` takes no decimals, a `decimal` a point or a comma. */
/** The long names of Postgres, and the short ones its users write (`\d` writes the long ones). */
const SHORT_TYPES: [RegExp, string][] = [
  [/^timestamp(\(\d+\))? with time zone/, "timestamptz$1"],
  [/^timestamp(\(\d+\))? without time zone/, "timestamp$1"],
  [/^time(\(\d+\))? with time zone/, "timetz$1"],
  [/^time(\(\d+\))? without time zone/, "time$1"],
  [/^character varying/, "varchar"],
  [/^character/, "char"],
  [/^double precision/, "float8"],
  [/^bit varying/, "varbit"],
];

/** A type as it is written short: `timestamptz` for `timestamp with time zone`. */
export function shortType(type: string) {
  const found = SHORT_TYPES.find(([long]) => long.test(type));
  return found ? type.replace(found[0], found[1]) : type;
}

export type NumberKind = "integer" | "decimal";

export function numberKindOf(type: string): NumberKind | undefined {
  if (/^(?:smallint|integer|bigint|int[248]?|smallserial|serial|bigserial)$/.test(type)) {
    return "integer";
  }
  if (/^(?:real|double precision|float[48]?|numeric|decimal)(?:\(\d+(?:,\s*\d+)?\))?$/.test(type)) {
    return "decimal";
  }
  return undefined;
}

/** What a field of a number says of a text that is not one. */
export const NOT_A_NUMBER = wordsOf<NumberKind>(["integer", "decimal"], (kind) =>
  i18n.t(`database:notANumber.${kind}`),
);

/**
 * A number typed as French writes it, `25,5` or `1 250`, as Postgres reads it: `25.5`, `1250`.
 * Undefined for a text that is no number of its kind: Postgres refused `25,5` in English.
 */
export function numberOf(text: string, kind: NumberKind): string | undefined {
  const plain = text.replaceAll(/[\s\u00a0\u202f]/g, "").replace(",", ".");
  const pattern = kind === "integer" ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
  return pattern.test(plain) ? plain : undefined;
}

/** A value of a boolean column as its switch shows it, or undefined for one it is not. */
export function booleanOf(value: unknown): boolean | undefined {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return undefined;
}

const pad = (number: number, size = 2) => String(number).padStart(size, "0");

/**
 * A time as the browser writes it in its fields: seconds only when there are some, and at most
 * milliseconds, as far as its fields go. The field then holds what it would write itself, and is
 * not set again under the fingers while a time is typed.
 */
function clock(hours: string, minutes: string, seconds = "00", fraction = "") {
  const milliseconds = fraction.slice(1, 4).padEnd(3, "0");
  const part = milliseconds === "000" ? "" : `.${milliseconds}`;
  return seconds === "00" && part === ""
    ? `${hours}:${minutes}`
    : `${hours}:${minutes}:${seconds}${part}`;
}

/**
 * A date, maybe its time and its zone, as Postgres writes them (Drizzle reads dates as text, which
 * the admin API gives as they are: `2026-12-08 09:30:00.123456+00`) or as JSON
 * (`2026-12-08T09:30:00.000Z`).
 */
const WRITTEN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?(Z|[+-]\d{2}(?::?\d{2}){0,2})?$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?$/;

/**
 * The moment a date, a time and a zone name. Read here rather than by `Date`, which reads the forms
 * of Postgres in some browsers only, and a year under 100 as one of the 1900s.
 */
function momentOf(written: RegExpExecArray) {
  const [, year, month, day, hours, minutes, seconds = "0", fraction = "", zone] = written;
  if (hours === undefined || minutes === undefined || zone === undefined) return undefined;
  const moment = new Date(0);
  moment.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  moment.setUTCHours(
    Number(hours),
    Number(minutes),
    Number(seconds),
    Number(fraction.slice(1, 4).padEnd(3, "0")),
  );
  if (zone !== "Z") {
    const [offsetHours = 0, offsetMinutes = 0, offsetSeconds = 0] = (
      zone.slice(1).match(/\d{2}/g) ?? []
    ).map(Number);
    const offset = (offsetHours * 3600 + offsetMinutes * 60 + offsetSeconds) * 1000;
    moment.setTime(moment.getTime() - (zone.startsWith("-") ? -offset : offset));
  }
  return moment;
}

/**
 * A value of a date, date and time or time column as its field writes it (`2026-12-08`,
 * `2026-12-08T10:30`, `10:30:15`), or undefined where it cannot: a text the browser does not read
 * (`infinity`, a date before Christ), a year past 9999. Its field is then its text. Past the
 * millisecond, its digits are not shown: they are sent again only if the field is changed.
 */
export function fieldOf(kind: ClockKind, value: unknown): string | undefined {
  if (value === "") return "";
  if (typeof value !== "string") return undefined;
  if (kind === "time") {
    const time = TIME.exec(value);
    return time ? clock(time[1]!, time[2]!, time[3], time[4]) : undefined;
  }
  const written = WRITTEN.exec(value);
  if (!written) return undefined;
  if (kind === "instant") {
    // A moment: at the hour of this browser, as the person who types it reads it.
    const moment = momentOf(written);
    if (moment === undefined) return undefined;
    const year = moment.getFullYear();
    if (year < 1 || year > 9999) return undefined;
    const date = `${pad(year, 4)}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
    return `${date}T${clock(
      pad(moment.getHours()),
      pad(moment.getMinutes()),
      pad(moment.getSeconds()),
      `.${pad(moment.getMilliseconds(), 3)}`,
    )}`;
  }
  // A date, or a date and time with no zone: its digits as they are written.
  const [, year, month, day, hours = "00", minutes = "00", seconds, fraction] = written;
  const date = `${year}-${month}-${day}`;
  return kind === "date" ? date : `${date}T${clock(hours, minutes, seconds, fraction)}`;
}

/**
 * What a field of a date, date and time or time column sends of what is typed: a moment as its
 * instant in UTC, which Postgres reads whatever its own zone; anything else as it is typed.
 */
export function typedOf(kind: ClockKind, typed: string): string {
  // A date and time without an offset is read at this browser's hour (ECMAScript).
  return kind === "instant" ? new Date(typed).toISOString() : typed;
}

/** A date, maybe its time, as French writes it: `05/12/2026`, `5.12.2026 14:30`. */
const FRENCH = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/** Whether a day is in its month, and an hour in its day. */
function exists([, year, month, day, hours = "0", minutes = "0", seconds = "0"]: RegExpExecArray) {
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  return (
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day) &&
    Number(hours) < 24 &&
    Number(minutes) < 60 &&
    Number(seconds) < 60
  );
}

/** How far this browser is from UTC at a date and time with no zone: `+01:00`. */
function offsetAt(local: string) {
  const minutes = -new Date(local).getTimezoneOffset();
  const size = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
}

/**
 * A date pasted in a column, as Postgres reads it whatever its settings: `05/12/2026` is the 5th of
 * December, which Postgres took for the 12th of May. A moment with no zone is at the hour of this
 * browser, as the form of a row enters it. Undefined for a text that is neither ISO nor French.
 */
export function pastedDateOf(kind: Exclude<ClockKind, "time">, text: string): string | undefined {
  const typed = text.trim();
  if (/^-?infinity$/i.test(typed)) return typed;
  const french = FRENCH.exec(typed);
  let iso = typed;
  if (french) {
    const [, day, , month, year, hours, minutes, seconds] = french;
    iso = `${year}-${pad(Number(month))}-${pad(Number(day))}`;
    if (hours !== undefined && kind !== "date") {
      iso += `T${pad(Number(hours))}:${minutes}${seconds === undefined ? "" : `:${seconds}`}`;
    }
  }
  const written = WRITTEN.exec(iso);
  if (!written || !exists(written)) return undefined;
  const [, year, month, day, hours = "00", minutes = "00", , , zone] = written;
  if (kind !== "instant" || zone !== undefined) return iso;
  const date = `${year}-${month}-${day}`;
  const time = written[4] === undefined ? "00:00" : iso.slice(date.length + 1);
  return `${date}T${time}${offsetAt(`${date}T${hours}:${minutes}`)}`;
}

/** The hour the moments are read at in this browser: `Europe/Paris`. */
export function browserZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * A value of a list said in words, as the form of a row shows it: `en_cours` reads « En cours ».
 * The code gives no label, only the value: its words are all there is to show.
 */
export function choiceSaid(value: string) {
  const words = value.replace(/[_-]+/g, " ").trim();
  return words === "" ? value : words.charAt(0).toLocaleUpperCase("fr") + words.slice(1);
}
