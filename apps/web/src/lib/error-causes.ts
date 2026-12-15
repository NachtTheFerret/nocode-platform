// What caused the error of a step or of a run, as the engine records it (test of 2026-12-13,
// J29): « fetch failed » says nothing of an address that does not exist, its cause does
// (`ENOTFOUND`). Read from what a project sends: bounded, and each field taken only when it has
// the type it should.

import { i18n } from "#src/i18n/i18n";
import { postgresRefusal } from "#src/lib/postgres-words";

/** A cause of an error: its name, its code when it has one (`ENOTFOUND`, `23503`), its message. */
export interface Cause {
  name: string;
  code?: string;
  message: string;
  /** Where Postgres refused a statement, as pg gives it (J37). */
  detail?: string;
  table?: string;
  column?: string;
  constraint?: string;
}

/** The engine keeps five; a project of another version could send more. */
const MOST = 10;

/** Codes of the network and of TLS that Node and undici give, in words. */
const CODES = {
  ENOTFOUND: "addressNotFound",
  EAI_AGAIN: "addressNotFoundNow",
  ECONNREFUSED: "refused",
  ECONNRESET: "cut",
  EPIPE: "cut",
  ETIMEDOUT: "timeout",
  EHOSTUNREACH: "hostUnreachable",
  ENETUNREACH: "networkUnreachable",
  UND_ERR_CONNECT_TIMEOUT: "connectTimeout",
  UND_ERR_HEADERS_TIMEOUT: "noAnswer",
  UND_ERR_BODY_TIMEOUT: "answerStopped",
  UND_ERR_SOCKET: "cut",
  CERT_HAS_EXPIRED: "certificateExpired",
  DEPTH_ZERO_SELF_SIGNED_CERT: "certificateSelfSigned",
  SELF_SIGNED_CERT_IN_CHAIN: "certificateSelfSigned",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "certificateUnverified",
  ERR_TLS_CERT_ALTNAME_INVALID: "certificateOtherName",
} as const;

/** A code in words, when it is one of those of the network. */
export const codeWords = (code: string | undefined) =>
  code !== undefined && Object.hasOwn(CODES, code)
    ? i18n.t(`errors:network.${CODES[code as keyof typeof CODES]}`)
    : undefined;

/** The causes of an error, the first one first. */
export function causesOf(error: unknown): Cause[] {
  const causes: Cause[] = [];
  let at = causeIn(error);
  while (at !== undefined && causes.length < MOST) {
    if (typeof at === "object") {
      const fields = at as Record<string, unknown>;
      const { name, code, message } = fields;
      const place = Object.fromEntries(
        PLACE.flatMap((key) => (typeof fields[key] === "string" ? [[key, fields[key]]] : [])),
      );
      causes.push({
        name: typeof name === "string" && name !== "" ? name : "Error",
        ...(typeof code === "string" || typeof code === "number" ? { code: String(code) } : {}),
        message: typeof message === "string" ? message : "",
        ...place,
      });
    } else {
      // A text, a number or a boolean: what JSON can hold besides an object.
      causes.push({
        name: "Error",
        message: typeof at === "string" ? at : (JSON.stringify(at) ?? ""),
      });
    }
    at = causeIn(at);
  }
  return causes;
}

const PLACE = ["detail", "table", "column", "constraint"] as const;

const causeIn = (error: unknown): unknown => {
  if (error === null || typeof error !== "object") return undefined;
  const { cause } = error as { cause?: unknown };
  return cause === null ? undefined : cause;
};

/**
 * Why an error came, in a few words: the deepest cause that has a code, a code of the network said
 * (« adresse introuvable (getaddrinfo ENOTFOUND chef.invalid) »), another as it is; else the
 * message of the last cause. None when it has no cause.
 */
export function causeWords(error: unknown): string | undefined {
  const causes = causesOf(error);
  const cause = causes.findLast((one) => one.code !== undefined) ?? causes.at(-1);
  if (!cause) return undefined;
  const words = codeWords(cause.code);
  if (words) return cause.message ? `${words} (${cause.message})` : words;
  const refused = postgresWords(cause);
  if (refused) return refused;
  return cause.code && cause.message
    ? i18n.t("common:labelled", { label: cause.code, text: cause.message })
    : cause.code || cause.message || undefined;
}

/** The columns a detail of Postgres names: « Key (site_id)=(…) is not present… » gives site_id. */
const keyOf = (detail: string | undefined) => /^Key \(([^)]+)\)=/.exec(detail ?? "")?.[1];

/** The table a detail of Postgres names last: « …in table "sites". » gives sites. */
const otherTableOf = (detail: string | undefined) => /table "([^"]+)"\.?$/.exec(detail ?? "")?.[1];

/**
 * A refusal of Postgres in words (test of 2026-12-13, J37), as the generated API answers it: from
 * its detail, which says which column and which row; else from its message, as the tab Données
 * says it.
 */
function postgresWords(cause: Cause): string | undefined {
  const columns = keyOf(cause.detail);
  const other = otherTableOf(cause.detail);
  const table = cause.table ?? i18n.t("errors:postgres.theTable");
  if (cause.code === "23505" && columns) {
    return i18n.t("errors:postgres.taken", { columns, table });
  }
  if (cause.code === "23503" && other) {
    // A row deleted that others point to: pg gives as its table the one that points, and names
    // the deleted row's in its message only.
    const pointed = /^update or delete on table "([^"]+)"/.exec(cause.message)?.[1];
    return cause.detail?.includes("is still referenced")
      ? i18n.t("errors:postgres.stillPointed", {
          other,
          table: pointed ?? i18n.t("errors:postgres.theTable"),
        })
      : columns && i18n.t("errors:postgres.noRow", { columns, table: other });
  }
  return cause.code?.startsWith("2") ? postgresRefusal(cause.message) : undefined;
}
