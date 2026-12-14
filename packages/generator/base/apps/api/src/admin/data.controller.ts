import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  RequestMethod,
  SerializeOptions,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { z } from "zod";

import { AdminKeyGuard } from "#src/admin/admin.guard";
import {
  type Data,
  DataRefusal,
  DEFAULT_ROWS,
  DELETE_ACTIONS,
  FILTER_OPS,
  MAX_DELETED,
  MAX_INSERTED,
  MAX_ROWS,
} from "#src/admin/data";

export const DATA = Symbol("DATA");

/**
 * The writes of the data, which the console sends from a page of another site to Local: the
 * protection against cross-site writes lets them through in development, as those of the test
 * mode. The key protects them.
 */
export const DATA_WRITES = [
  { path: "admin/v1/tables/:table/rows", method: RequestMethod.POST },
  { path: "admin/v1/tables/:table/rows/batch", method: RequestMethod.POST },
  { path: "admin/v1/tables/:table/rows", method: RequestMethod.PATCH },
  { path: "admin/v1/tables/:table/rows", method: RequestMethod.DELETE },
];

const tableName = z.object({ table: z.string().min(1) });

/** A row as plain JSON, by column. */
const row = z.record(z.string(), z.unknown());
/** The values of the columns of a primary key: the row they name. */
const key = z.record(z.string(), z.unknown());

const tablesResponse = z
  .object({
    /** Whether the rows may be written here: in development, or where ADMIN_DATA_WRITES opens it. */
    writes: z.boolean(),
    tables: z.array(
      z.object({
        name: z.string(),
        columns: z.array(
          z.object({
            name: z.string(),
            type: z.string(),
            notNull: z.boolean(),
            hasDefault: z.boolean(),
            primaryKey: z.boolean(),
            values: z.array(z.string()).optional(),
          }),
        ),
        primaryKey: z.array(z.string()),
        foreignKeys: z.array(
          z.object({
            columns: z.array(z.string()),
            table: z.string(),
            foreignColumns: z.array(z.string()),
            onDelete: z.enum(DELETE_ACTIONS),
          }),
        ),
      }),
    ),
  })
  .meta({ id: "AdminTables" });

const filter = z.object({
  column: z.string().min(1),
  op: z.enum(FILTER_OPS),
  value: z.unknown().optional(),
});

/** `filter` is a JSON array of conditions, all of which a row meets. */
const rowsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_ROWS).default(DEFAULT_ROWS),
  offset: z.coerce.number().int().min(0).default(0),
  sort: z.string().min(1).optional(),
  order: z.enum(["asc", "desc"]).default("asc"),
  filter: z
    .string()
    .transform((text, context) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        context.addIssue({ code: "custom", message: "filter is no JSON" });
        return z.NEVER;
      }
    })
    .pipe(z.array(filter).max(20))
    .optional(),
});

const rowsResponse = z.object({ rows: z.array(row), total: z.int() }).meta({ id: "AdminRows" });
const rowResponse = z.object({ row }).meta({ id: "AdminRow" });
const deletedResponse = z.object({ deleted: z.int() }).meta({ id: "AdminDeleted" });

const insertBody = z.object({ values: row }).meta({ id: "AdminInsertRow" });
const insertManyBody = z
  .object({ rows: z.array(row).min(1).max(MAX_INSERTED) })
  .meta({ id: "AdminInsertRows" });
const insertedResponse = z.object({ rows: z.array(row) }).meta({ id: "AdminInsertedRows" });
const updateBody = z.object({ key, values: row }).meta({ id: "AdminUpdateRow" });
const deleteBody = z
  .object({ keys: z.array(key).min(1).max(MAX_DELETED) })
  .meta({ id: "AdminDeleteRows" });

/** A refusal about the data as the answer of its status. */
async function answered<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DataRefusal) {
      throw new HttpException(error.message, error.status);
    }
    throw error;
  }
}

/**
 * The data of the project (revision 6): its tables as its code declares them, a page of rows,
 * and, where writing is open, a row added, changed or deleted; revision 15 adds rows by the
 * hundred, a filter `in` and what deleting a row does to those that point at it.
 */
@ApiTags("admin")
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "No key, or another one than ADMIN_API_KEY" })
@ApiNotFoundResponse({ description: "No such table or row, or no ADMIN_API_KEY: closed" })
@UseGuards(AdminKeyGuard)
@Controller("admin/v1/tables")
export class AdminDataController {
  constructor(@Inject(DATA) private readonly data: Data) {}

  @Get()
  @SerializeOptions({ schema: tablesResponse })
  @ApiOkResponse({ standardSchema: tablesResponse })
  adminListTables() {
    return { writes: this.data.writes, tables: this.data.tables() };
  }

  @Get(":table/rows")
  @SerializeOptions({ schema: rowsResponse })
  @ApiOkResponse({ standardSchema: rowsResponse })
  @ApiBadRequestResponse({ description: "A column, a filter or a value Postgres refuses" })
  adminListRows(
    @Param({ schema: tableName }) { table }: z.output<typeof tableName>,
    @Query({ schema: rowsQuery }) query: z.output<typeof rowsQuery>,
  ) {
    return answered(() => this.data.rows(table, { ...query, filters: query.filter }));
  }

  @Post(":table/rows")
  @HttpCode(201)
  @SerializeOptions({ schema: rowResponse })
  @ApiCreatedResponse({ standardSchema: rowResponse })
  @ApiForbiddenResponse({ description: "Writing the data is closed here" })
  adminInsertRow(
    @Param({ schema: tableName }) { table }: z.output<typeof tableName>,
    @Body({ schema: insertBody }) { values }: z.output<typeof insertBody>,
  ) {
    return answered(async () => ({ row: await this.data.insert(table, values) }));
  }

  /**
   * Revision 15: rows added, all or none: a refusal says which, « Row 3: … », and adds nothing.
   */
  @Post(":table/rows/batch")
  @HttpCode(201)
  @SerializeOptions({ schema: insertedResponse })
  @ApiCreatedResponse({ standardSchema: insertedResponse })
  @ApiForbiddenResponse({ description: "Writing the data is closed here" })
  adminInsertRows(
    @Param({ schema: tableName }) { table }: z.output<typeof tableName>,
    @Body({ schema: insertManyBody }) body: z.output<typeof insertManyBody>,
  ) {
    return answered(async () => ({ rows: await this.data.insertMany(table, body.rows) }));
  }

  @Patch(":table/rows")
  @SerializeOptions({ schema: rowResponse })
  @ApiOkResponse({ standardSchema: rowResponse })
  @ApiForbiddenResponse({ description: "Writing the data is closed here" })
  adminUpdateRow(
    @Param({ schema: tableName }) { table }: z.output<typeof tableName>,
    @Body({ schema: updateBody }) body: z.output<typeof updateBody>,
  ) {
    return answered(async () => {
      const changed = await this.data.update(table, body.key, body.values);
      if (!changed) {
        throw new NotFoundException("No such row");
      }
      return { row: changed };
    });
  }

  @Delete(":table/rows")
  @SerializeOptions({ schema: deletedResponse })
  @ApiOkResponse({ standardSchema: deletedResponse })
  @ApiForbiddenResponse({ description: "Writing the data is closed here" })
  adminDeleteRows(
    @Param({ schema: tableName }) { table }: z.output<typeof tableName>,
    @Body({ schema: deleteBody }) { keys }: z.output<typeof deleteBody>,
  ) {
    return answered(async () => ({ deleted: await this.data.remove(table, keys) }));
  }
}
