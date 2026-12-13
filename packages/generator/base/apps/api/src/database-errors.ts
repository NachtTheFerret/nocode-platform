import { type ArgumentsHost, Catch, HttpException, HttpStatus, Logger } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { DrizzleQueryError } from "drizzle-orm";

/** What Postgres says of a statement it refuses, as pg passes it on under the error of Drizzle. */
interface PostgresError {
  code: string;
  message: string;
  detail?: string;
  table?: string;
  column?: string;
  constraint?: string;
}

/** The error of Postgres under that of Drizzle, which only gives the statement and its values. */
function postgresErrorOf(error: DrizzleQueryError): PostgresError | undefined {
  const { cause } = error;
  if (cause === undefined || typeof (cause as { code?: unknown }).code !== "string") {
    return undefined;
  }
  const { code, message, detail, table, column, constraint } = cause as Partial<PostgresError>;
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  return {
    code: code!,
    message: text(message) ?? "",
    detail: text(detail),
    table: text(table),
    column: text(column),
    constraint: text(constraint),
  };
}

/** The columns a detail of Postgres names: « Key (site_id)=(…) is not present… » gives site_id. */
const keyOf = (detail: string | undefined) => /^Key \(([^)]+)\)=/.exec(detail ?? "")?.[1];

/** The table a detail of Postgres names last: « …in table "sites". » gives sites. */
const tableOf = (detail: string | undefined) => /table "([^"]+)"\.?$/.exec(detail ?? "")?.[1];

/**
 * The table of a row deleted or changed that others still point to: pg gives as its `table` the
 * one that points, and names this one in its message only.
 */
const pointedOf = (message: string) => /^update or delete on table "([^"]+)"/.exec(message)?.[1];

/**
 * A statement that the values of the caller made Postgres refuse, as the answer of a request: 409
 * when the row conflicts with others (a value taken, rows that still point to it), 422 when a
 * value is wrong (a reference to no row, a value missing, a check). In French, as the console
 * says it: the caller reads it. Undefined for any other error, the server's.
 */
export function refusalOf(error: PostgresError): { status: number; message: string } | undefined {
  const table = error.table ?? "la table";
  switch (error.code) {
    case "23505": {
      const columns = keyOf(error.detail);
      return {
        status: HttpStatus.CONFLICT,
        message: columns
          ? `Valeur déjà prise pour ${columns} : une autre ligne de ${table} l'a déjà.`
          : `Une autre ligne de ${table} a déjà cette valeur (${error.constraint ?? "unique"}).`,
      };
    }
    case "23503": {
      const other = tableOf(error.detail);
      // An update or a delete of a row that rows of another table point to.
      if (error.detail?.includes("is still referenced")) {
        return {
          status: HttpStatus.CONFLICT,
          message: `Des lignes de ${other ?? table} renvoient encore à cette ligne de ${pointedOf(error.message) ?? "la table"}.`,
        };
      }
      const columns = keyOf(error.detail);
      return {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        message:
          columns && other
            ? `${columns} ne renvoie à aucune ligne de ${other}.`
            : `Une valeur renvoie à une ligne qui n'existe pas (${error.constraint ?? "clé étrangère"}).`,
      };
    }
    case "23502":
      return {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        message: `${error.column ?? "Une colonne"} est obligatoire dans ${table}.`,
      };
    case "23514":
      return {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        message: `Une valeur ne respecte pas la règle ${error.constraint ?? "de contrôle"} de ${table}.`,
      };
    default:
      return undefined;
  }
}

/**
 * A statement Postgres refused in a request (test of 2026-12-13, J21). A refusal of the caller's
 * values answers its status and what is wrong, where Nest answered a mute 500. Any other is the
 * server's: a 500 still, logged under what Postgres said, as Nest would log it under « Failed
 * query: … », the statement, which hides why.
 */
@Catch(DrizzleQueryError)
export class DatabaseErrorFilter extends BaseExceptionFilter {
  private readonly logger = new Logger("Postgres");

  override catch(error: DrizzleQueryError, host: ArgumentsHost) {
    const postgres = postgresErrorOf(error);
    const refusal = postgres && refusalOf(postgres);
    if (refusal) {
      super.catch(new HttpException(refusal.message, refusal.status), host);
      return;
    }
    this.logger.error(
      { err: error, ...(postgres && { code: postgres.code }) },
      postgres?.message || error.message,
    );
    // The body Nest answers for an error it does not know, which it would log a second time.
    super.catch(
      new HttpException(
        { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, message: "Internal server error" },
        HttpStatus.INTERNAL_SERVER_ERROR,
      ),
      host,
    );
  }
}
