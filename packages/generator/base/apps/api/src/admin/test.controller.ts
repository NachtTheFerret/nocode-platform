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
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { type Db, resetDatabase } from "@repo/db";
import { type Engine, MAX_BREAKPOINTS } from "@repo/workflow";
import { type Admin, MAX_EMISSIONS } from "@repo/workflow/admin";
import { toResponse } from "@repo/workflow/runtime";
import { z } from "zod";

import { ADMIN } from "#src/admin/admin.controller";
import { AdminKeyGuard } from "#src/admin/admin.guard";
import { DB } from "#src/database";
import { type ApiEnv, ENV } from "#src/env";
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

/** The test mode is the development's: in production, its routes are not there. */
@Injectable()
export class TestModeGuard implements CanActivate {
  constructor(
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(ENGINE) private readonly engine: Engine,
  ) {}

  canActivate() {
    if (this.env.NODE_ENV === "production" || this.engine.test === undefined) {
      throw new NotFoundException("No test mode in production");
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
const resumeBody = z.object({
  /** Until the next step only. */
  step: z.boolean().optional(),
});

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
const requestBody = z.object({
  method: z.enum(METHODS),
  /** A path of the app and its query: `/orders?status=paid`. Never one of the admin API. */
  path: z
    .string()
    .max(2048)
    .regex(/^\/(?!\/)/, "A path of the app, from its root")
    .refine((path) => !/^\/admin(\/|$|\?)/.test(path), "Not a route of the admin API"),
  headers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/), z.string().max(8192)).optional(),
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

/** Headers the request does not take from the caller: the app's own, or the transport's. */
const OWN_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding"]);

/**
 * The test mode of the console of the platform, in development only (`meta.test`): breakpoints,
 * runs let go on or moved on in time, emissions, the database reset to its test data, and a
 * route of the app called from the console.
 */
@ApiTags("admin")
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "No key, or another one than ADMIN_API_KEY" })
@ApiNotFoundResponse({ description: "In production, or no ADMIN_API_KEY: no test mode" })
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
  async adminTestStartRun(@Body({ schema: startBody }) body: z.output<typeof startBody>) {
    if (!this.runsHere(body.workflow)) {
      throw new NotFoundException(`This app runs no workflow ${body.workflow} in the background`);
    }
    try {
      return { id: await this.engine.trigger(body.workflow, body.input) };
    } catch (error) {
      throw refusalOf(error);
    }
  }

  /** Lets a run stopped at a breakpoint go on, to its end or (`step`) to its next step. */
  @Post("runs/:id/resume")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "It goes on" })
  @ApiConflictResponse({ description: "It is not stopped at a breakpoint" })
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
    } catch {
      throw new ConflictException(`The route did not answer within ${REQUEST_TIMEOUT_MS / 1000} s`);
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

  /** Whether the engine of this app runs the workflow: not one run in a request only. */
  private runsHere(workflow: string) {
    return [...this.catalog.definitions.values()].some(
      (definition) => definition.slug === workflow && definition.trigger.type !== "http",
    );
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

/** At most `maxBytes` of a body, as text; the rest is not read. */
async function startOf(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  if (!reader) {
    return { text: "", truncated: false };
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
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
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated };
}
