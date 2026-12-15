import type { AddressInfo } from "node:net";

import {
  BadRequestException,
  Body,
  type CanActivate,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  RequestMethod,
  SerializeOptions,
  UseGuards,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { type Db, resetDatabase } from "@repo/db";
import { type Engine, MAX_BREAKPOINTS, WorkflowUnavailable } from "@repo/workflow";
import { type Admin, MAX_EMISSIONS } from "@repo/workflow/admin";
import { toResponse } from "@repo/workflow/runtime";
import { z } from "zod";

import { ADMIN } from "#src/admin/admin.controller";
import { AdminKeyGuard } from "#src/admin/admin.guard";
import { DB } from "#src/database";
import { type ApiEnv, ENV, testModeOpen } from "#src/env";
import { ENGINE, WORKFLOW_CATALOG, type WorkflowCatalog } from "#src/workflows/workflows.module";

/**
 * The writes of the test mode, which the console sends from a page of another site: the
 * protection against cross-site writes lets them through in development. The key protects them,
 * which no other page knows, as it protects the reads.
 */
export const TEST_WRITES = [
  { path: "admin/v1/test/breakpoints", method: RequestMethod.PUT },
  { path: "admin/v1/test/runs", method: RequestMethod.POST },
  { path: "admin/v1/test/runs/:id/resume", method: RequestMethod.POST },
  { path: "admin/v1/test/runs/:id/advance", method: RequestMethod.POST },
  { path: "admin/v1/test/events", method: RequestMethod.POST },
  { path: "admin/v1/test/reset", method: RequestMethod.POST },
  { path: "admin/v1/test/request", method: RequestMethod.POST },
];

/** At most this much of the answer of a route is given back, in bytes. */
const MAX_ANSWER_BYTES = 1024 * 1024;
/** A route of the app that takes longer is given up on. */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * The test mode is the development's, and that of an app ADMIN_TEST_MODE opens it in (the Dev of
 * the platform): elsewhere, its routes are not there.
 */
@Injectable()
export class TestModeGuard implements CanActivate {
  constructor(
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(ENGINE) private readonly engine: Engine,
  ) {}

  canActivate() {
    if (!testModeOpen(this.env) || this.engine.test === undefined) {
      throw new NotFoundException(
        this.env.NODE_ENV === "production"
          ? "No test mode in production: ADMIN_TEST_MODE=on opens it"
          : "No test mode here: ADMIN_TEST_MODE=off closes it",
      );
    }
    return true;
  }
}

const instant = z.iso.datetime({ offset: true }).nullable();

const breakpoint = z.object({
  workflow: z.string().min(1).max(200),
  step: z.string().min(1).max(500),
});
const breakpointsBody = z.object({ breakpoints: z.array(breakpoint).max(MAX_BREAKPOINTS) });
const breakpointsResponse = z
  .object({ breakpoints: z.array(breakpoint) })
  .meta({ id: "AdminTestBreakpoints" });

const runParams = z.object({ id: z.uuid() });
const startBody = z.object({ workflow: z.string().min(1), input: z.unknown() });
const startedResponse = z.object({ id: z.uuid() }).meta({ id: "AdminTestStarted" });
/** No body at all: to its end. */
const resumeBody = z
  .object({
    /** Until the next step only. */
    step: z.boolean().optional(),
  })
  .default({});

const emitBody = z.object({ event: z.string().min(1), payload: z.unknown() });
const emittedResponse = z.object({ id: z.uuid() }).meta({ id: "AdminTestEmitted" });

const emissionsQuery = z.object({
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_EMISSIONS).optional(),
});
const emissionsResponse = z
  .object({
    emissions: z.array(
      z.object({
        id: z.uuid(),
        seq: z.int(),
        event: z.string(),
        payload: z.unknown(),
        sourceRunId: z.uuid().nullable(),
        sourceStepKey: z.string().nullable(),
        createdAt: instant,
        dispatchedAt: instant,
      }),
    ),
    last: z.int().nullable(),
  })
  .meta({ id: "AdminTestEmissions" });

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/**
 * Whether a path leads to the admin API once the URL is read as fetch reads it: whatever its
 * case, and with its dot segments (`/x/../admin`, `/%2e/admin`) and its backslashes resolved.
 */
function isAdminPath(path: string) {
  const pathname = URL.parse(`http://127.0.0.1${path}`)?.pathname;
  return pathname === undefined || /^\/admin(\/|$)/i.test(pathname);
}

const requestBody = z.object({
  method: z.enum(METHODS),
  /** A path of the app and its query: `/orders?status=paid`. Never one of the admin API. */
  path: z
    .string()
    .max(2048)
    .regex(/^\/(?!\/)/, "A path of the app, from its root")
    .refine((path) => !isAdminPath(path), "Not a route of the admin API"),
  /** Values fetch sends as they are: Latin-1, on one line. */
  headers: z
    .record(
      z.string().regex(/^[A-Za-z0-9-]+$/),
      z
        .string()
        .max(8192)
        .regex(/^[\t\x20-\x7e\x80-\xff]*$/, "Latin-1 on one line"),
    )
    .optional(),
  /** Sent as JSON. */
  body: z.unknown().optional(),
});
const answerResponse = z
  .object({
    status: z.int(),
    contentType: z.string().nullable(),
    body: z.string(),
    /** Only the start of the answer is given back. */
    truncated: z.boolean(),
    ms: z.int(),
  })
  .meta({ id: "AdminTestAnswer" });

/**
 * Headers the request does not take from the caller: the app's own, or the transport's, some of
 * which fetch refuses outright.
 */
const OWN_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
  "expect",
]);

/**
 * The test mode of the console of the platform, in development or with ADMIN_TEST_MODE=on
 * (`meta.test`): breakpoints, runs let go on or moved on in time, emissions, the database reset to
 * its test data, and a route of the app called from the console.
 */
@ApiTags("admin")
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "No key, or another one than ADMIN_API_KEY" })
@ApiNotFoundResponse({
  description: "In production without ADMIN_TEST_MODE=on, or no ADMIN_API_KEY: no test mode",
})
@UseGuards(AdminKeyGuard, TestModeGuard)
@Controller("admin/v1/test")
export class AdminTestController {
  constructor(
    @Inject(ENGINE) private readonly engine: Engine,
    @Inject(ADMIN) private readonly admin: Admin,
    @Inject(DB) private readonly db: Db,
    @Inject(WORKFLOW_CATALOG) private readonly catalog: WorkflowCatalog,
    @Inject(HttpAdapterHost) private readonly adapter: HttpAdapterHost,
  ) {}

  private get tools() {
    return this.engine.test!;
  }

  /** The breakpoints of this app. In its memory: they go when it restarts (`meta.startedAt`). */
  @Get("breakpoints")
  @SerializeOptions({ schema: breakpointsResponse })
  @ApiOkResponse({ standardSchema: breakpointsResponse })
  adminTestListBreakpoints() {
    return { breakpoints: this.tools.tools.listBreakpoints() };
  }

  /** Replaces them: each one stops a run of the workflow before its step of that key. */
  @Put("breakpoints")
  @SerializeOptions({ schema: breakpointsResponse })
  @ApiOkResponse({ standardSchema: breakpointsResponse })
  @ApiBadRequestResponse({ description: `More than ${MAX_BREAKPOINTS}, or one that is invalid` })
  adminTestSetBreakpoints(
    @Body({ schema: breakpointsBody }) { breakpoints }: z.output<typeof breakpointsBody>,
  ) {
    this.tools.tools.setBreakpoints(breakpoints);
    return { breakpoints: this.tools.tools.listBreakpoints() };
  }

  /** A run of a workflow this app runs, with this input: « Relancer avec la même entrée ». */
  @Post("runs")
  @SerializeOptions({ schema: startedResponse })
  @ApiCreatedResponse({ standardSchema: startedResponse })
  @ApiBadRequestResponse({ description: "An input its workflow refuses" })
  @ApiConflictResponse({ description: "Its workflow is cut" })
  async adminTestStartRun(@Body({ schema: startBody }) body: z.output<typeof startBody>) {
    if (!this.runsHere(body.workflow)) {
      throw new NotFoundException(`This app runs no workflow ${body.workflow} in the background`);
    }
    try {
      return { id: await this.engine.trigger(body.workflow, body.input) };
    } catch (error) {
      // This app runs it: it is cut. Said as the relaunch of a run says it.
      if (error instanceof WorkflowUnavailable) {
        throw new ConflictException(`The workflow ${body.workflow} is disabled`);
      }
      throw refusalOf(error);
    }
  }

  /** Lets a run stopped at a breakpoint go on, to its end or (`step`) to its next step. */
  @Post("runs/:id/resume")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "It goes on" })
  @ApiConflictResponse({ description: "It is not stopped at a breakpoint" })
  // Its schema stays that of resumeBody: OpenAPI only learns that it may be left out.
  @ApiBody({ required: false })
  async adminTestResumeRun(
    @Param({ schema: runParams }) { id }: z.output<typeof runParams>,
    @Body({ schema: resumeBody }) { step }: z.output<typeof resumeBody>,
  ) {
    await this.mine(id);
    if (!(await this.tools.resume(id, { step: step ?? false }))) {
      throw new ConflictException("The run is not stopped at a breakpoint");
    }
  }

  /** « Avancer le temps »: its sleep, its wait or its delay before a retry ends now. */
  @Post("runs/:id/advance")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "Its time came" })
  @ApiConflictResponse({ description: "It neither sleeps nor waits" })
  async adminTestAdvanceRun(@Param({ schema: runParams }) { id }: z.output<typeof runParams>) {
    await this.mine(id);
    if (!(await this.tools.advance(id))) {
      throw new ConflictException("The run neither sleeps nor waits");
    }
  }

  /** Emits an event this app knows, as its code would: « Envoyer un événement ». */
  @Post("events")
  @SerializeOptions({ schema: emittedResponse })
  @ApiCreatedResponse({ standardSchema: emittedResponse })
  @ApiBadRequestResponse({ description: "A payload the event refuses" })
  async adminTestEmitEvent(
    @Body({ schema: emitBody }) { event, payload }: z.output<typeof emitBody>,
  ) {
    if (!this.catalog.events.some((known) => known.name === event)) {
      throw new NotFoundException(`This app knows no event ${event}`);
    }
    try {
      return { id: await this.engine.emit(event, payload) };
    } catch (error) {
      throw refusalOf(error);
    }
  }

  /** The emissions of the project, the last ones, or those after `after`, oldest first. */
  @Get("events")
  @SerializeOptions({ schema: emissionsResponse })
  @ApiOkResponse({ standardSchema: emissionsResponse })
  async adminTestListEvents(
    @Query({ schema: emissionsQuery }) query: z.output<typeof emissionsQuery>,
  ) {
    return toResponse(await this.admin.emissions(query));
  }

  /**
   * « Réinitialiser la base »: empties the tables of the project and the runs and emissions of the
   * engine, then writes the test data of `packages/db/src/seed.ts`. For every app of the project:
   * they share the database.
   */
  @Post("reset")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "The database holds the test data only" })
  async adminTestResetDatabase() {
    await resetDatabase(this.db);
  }

  /**
   * Calls a route of this app as a client would, and gives back its answer: « Envoyer la requête ».
   * Through the admin API, behind its key: the routes of the app answer no other site.
   */
  @Post("request")
  @HttpCode(200)
  @SerializeOptions({ schema: answerResponse })
  @ApiOkResponse({ standardSchema: answerResponse })
  @ApiBadRequestResponse({ description: "A path of the admin API, or a header fetch cannot send" })
  @ApiConflictResponse({ description: "The app does not listen yet, or the route did not answer" })
  async adminTestSendRequest(@Body({ schema: requestBody }) request: z.output<typeof requestBody>) {
    const address = this.adapter.httpAdapter.getHttpServer().address() as AddressInfo | null;
    if (!address) {
      throw new ConflictException("The app does not listen yet");
    }
    const headers = Object.fromEntries(
      Object.entries(request.headers ?? {}).filter(
        ([name]) => !OWN_HEADERS.has(name.toLowerCase()),
      ),
    );
    const hasBody = request.body !== undefined && request.method !== "GET";
    const started = performance.now();
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${address.port}${request.path}`, {
        method: request.method,
        headers: hasBody ? { "content-type": "application/json", ...headers } : headers,
        ...(hasBody && { body: JSON.stringify(request.body) }),
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new ConflictException(
          `The route did not answer within ${REQUEST_TIMEOUT_MS / 1000} s`,
        );
      }
      // Another failure, as a connection closed before the answer: what the transport says of it.
      throw new ConflictException(`The route did not answer: ${reasonOf(error)}`);
    }
    const { text, truncated } = await startOf(response, MAX_ANSWER_BYTES);
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      body: text,
      truncated,
      ms: Math.round(performance.now() - started),
    };
  }

  /**
   * Whether the engine of this app starts runs of the workflow: its current version, the highest,
   * is not run in a request. One moved to HTTP keeps its old version for the runs under way only.
   */
  private runsHere(workflow: string) {
    const current = [...this.catalog.definitions.values()]
      .filter((definition) => definition.slug === workflow)
      .toSorted((a, b) => b.version - a.version)[0];
    return current !== undefined && current.trigger.type !== "http";
  }

  /** A run this app has the code for: its own runs are let go on here, not in another app. */
  private async mine(runId: string) {
    if (!(await this.engine.owns(runId))) {
      throw new NotFoundException("No run of a workflow of this app with this id");
    }
  }
}

/** A refusal of the engine as an answer: an input or a payload its schema refuses is a 400. */
function refusalOf(error: unknown) {
  if (error instanceof z.ZodError) {
    return new BadRequestException(error.issues.map((issue) => issue.message).join("; "));
  }
  return error;
}

/** What an error of fetch says: its cause, as `fetch failed` says nothing. */
function reasonOf(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error) {
    return cause.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * At most `maxBytes` of a body, as text; the rest is not read. A body that breaks off (the route
 * closed its connection, or took longer than the time given) is given as far as it came.
 */
async function startOf(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  if (!reader) {
    return { text: "", truncated: false };
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (size + value.byteLength > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - size));
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    truncated = true;
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated };
}
