import {
  applyDecorators,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  UseFilters,
} from "@nestjs/common";
import {
  ApiFailedDependencyResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { type AdminTarget, TEST_TIMEOUT_MS } from "@repo/environment-reader";
import {
  adminTestAnswerSchema,
  adminTestCreatedSchema,
  adminTestEmissionsSchema,
  environmentErrorSchema,
  testBreakpointsSchema,
  testEmissionsQuerySchema,
  testEmitEventSchema,
  testRequestSchema,
  testResumeRunSchema,
  testStartRunSchema,
} from "@repo/schemas";
import { z } from "zod";

import { AdminClient, EnvironmentErrorFilter } from "#src/projects/admin-client";
import { EnvironmentHealthService } from "#src/projects/environment-health";
import { ProjectsService } from "#src/projects/projects.service";

const applicationParams = z.object({
  projectId: z.uuid(),
  environmentId: z.uuid(),
  applicationId: z.uuid(),
});
const runParams = applicationParams.extend({ runId: z.uuid() });

const breakpoints = testBreakpointsSchema.meta({ id: "TestBreakpoints" });
const created = adminTestCreatedSchema.meta({ id: "TestCreated" });
const emissions = adminTestEmissionsSchema.meta({ id: "TestEmissions" });
const answer = adminTestAnswerSchema.meta({ id: "TestAnswer" });

/**
 * A route of the test mode of one API of an environment: the platform relays it to that app, for
 * Dev. Local answers it from the browser (ADR 0020); Staging and Production have none.
 */
const RelaysTheTestMode = (...more: string[]) =>
  applyDecorators(
    ...["projectId", "environmentId", "applicationId", ...more].map((name) =>
      ApiParam({ name, required: true, schema: { type: "string", format: "uuid" } }),
    ),
    ApiBadRequestResponse({ description: "An id, a query or a body that is invalid" }),
    ApiNotFoundResponse({
      description:
        "No such project, environment or API deployed in it; or what the app does not know: a workflow, an event, a run of another app",
    }),
    ApiForbiddenResponse({
      description:
        "Staging or Production, where the test mode does not run; or a protected environment",
    }),
    ApiConflictResponse({
      description:
        "Local, which the browser reads; a test mode that is not open there (Dev not deployed again since); or a run that is not stopped, or neither sleeps nor waits",
    }),
    ApiFailedDependencyResponse({
      description: "The environment does not answer, refuses the key, or answers otherwise",
      standardSchema: environmentErrorSchema.meta({ id: "EnvironmentError" }),
    }),
  );

/**
 * The test mode of Dev (revision 5 of the admin API, `/admin/v1/test`), relayed to one of its APIs
 * with the key the platform keeps: its breakpoints, the runs it starts, lets go on or moves on in
 * time, the events it emits, its database reset to its test data, a route of the app called. The
 * project opens it in Dev (ADMIN_TEST_MODE=on, given by the executor). Each write is sent once.
 */
@ApiTags("projects")
@UseFilters(EnvironmentErrorFilter)
@Controller("projects/:projectId/environments/:environmentId/applications/:applicationId/test")
export class TestModeController {
  constructor(
    @Inject(EnvironmentHealthService) private readonly health: EnvironmentHealthService,
    @Inject(AdminClient) private readonly admin: AdminClient,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
  ) {}

  /** Its breakpoints, in the memory of the app: they go when it restarts. */
  @Get("breakpoints")
  @RelaysTheTestMode()
  @ApiOkResponse({ standardSchema: breakpoints })
  listTestBreakpoints(@Param({ schema: applicationParams }) params: Params) {
    return this.call(params, (target) =>
      this.admin.test(target, "breakpoints", { schema: testBreakpointsSchema }),
    );
  }

  /** Replaces them: each stops a run of its workflow before its step of that key. */
  @Put("breakpoints")
  @RelaysTheTestMode()
  @ApiOkResponse({ standardSchema: breakpoints })
  setTestBreakpoints(
    @Param({ schema: applicationParams }) params: Params,
    @Body({ schema: testBreakpointsSchema }) body: z.output<typeof testBreakpointsSchema>,
  ) {
    return this.call(params, (target) =>
      this.admin.test(target, "breakpoints", {
        method: "PUT",
        body,
        schema: testBreakpointsSchema,
        timeoutMs: TEST_TIMEOUT_MS,
      }),
    );
  }

  /** A run of a workflow the app runs, with this input: « Relancer avec la même entrée ». */
  @Post("runs")
  @RelaysTheTestMode()
  @ApiCreatedResponse({ standardSchema: created })
  startTestRun(
    @Param({ schema: applicationParams }) params: Params,
    @Body({ schema: testStartRunSchema }) body: z.output<typeof testStartRunSchema>,
  ) {
    return this.call(params, (target) =>
      this.admin.test(target, "runs", {
        method: "POST",
        body,
        schema: adminTestCreatedSchema,
        timeoutMs: TEST_TIMEOUT_MS,
      }),
    );
  }

  /** A run stopped at a breakpoint let go on: to its end, or (`step`) to its next step. */
  @Post("runs/:runId/resume")
  @HttpCode(204)
  @RelaysTheTestMode("runId")
  @ApiNoContentResponse({ description: "It goes on" })
  async resumeTestRun(
    @Param({ schema: runParams }) params: z.output<typeof runParams>,
    @Body({ schema: testResumeRunSchema }) body: z.output<typeof testResumeRunSchema>,
  ) {
    await this.call(params, (target) =>
      this.admin.test(target, `runs/${params.runId}/resume`, {
        method: "POST",
        body,
        timeoutMs: TEST_TIMEOUT_MS,
      }),
    );
  }

  /** « Avancer le temps »: its sleep, its wait or its delay before a retry ends now. */
  @Post("runs/:runId/advance")
  @HttpCode(204)
  @RelaysTheTestMode("runId")
  @ApiNoContentResponse({ description: "Its time came" })
  async advanceTestRun(@Param({ schema: runParams }) params: z.output<typeof runParams>) {
    await this.call(params, (target) =>
      this.admin.test(target, `runs/${params.runId}/advance`, {
        method: "POST",
        timeoutMs: TEST_TIMEOUT_MS,
      }),
    );
  }

  /** The emissions of the project: the last ones, or those after `after`, oldest first. */
  @Get("events")
  @RelaysTheTestMode()
  @ApiOkResponse({ standardSchema: emissions })
  listTestEmissions(
    @Param({ schema: applicationParams }) params: Params,
    @Query({ schema: testEmissionsQuerySchema }) query: z.output<typeof testEmissionsQuerySchema>,
  ) {
    return this.call(params, (target) =>
      this.admin.test(target, "events", {
        query: Object.fromEntries(
          Object.entries(query).flatMap(([name, value]) =>
            value === undefined ? [] : [[name, String(value)]],
          ),
        ),
        schema: adminTestEmissionsSchema,
      }),
    );
  }

  /** An event the app knows, emitted as its code would: « Envoyer un événement ». */
  @Post("events")
  @RelaysTheTestMode()
  @ApiCreatedResponse({ standardSchema: created })
  emitTestEvent(
    @Param({ schema: applicationParams }) params: Params,
    @Body({ schema: testEmitEventSchema }) body: z.output<typeof testEmitEventSchema>,
  ) {
    return this.call(params, (target) =>
      this.admin.test(target, "events", {
        method: "POST",
        body,
        schema: adminTestCreatedSchema,
        timeoutMs: TEST_TIMEOUT_MS,
      }),
    );
  }

  /**
   * « Réinitialiser la base »: the tables of the project and the runs and emissions of its engine
   * emptied, then its test data written. In Dev, the data written there is gone with them.
   */
  @Post("reset")
  @HttpCode(204)
  @RelaysTheTestMode()
  @ApiNoContentResponse({ description: "The database holds the test data only" })
  async resetTestDatabase(@Param({ schema: applicationParams }) params: Params) {
    await this.call(params, (target) =>
      this.admin.test(target, "reset", { method: "POST", timeoutMs: TEST_TIMEOUT_MS }),
    );
  }

  /** A route of the app called as a client would, and its answer: « Envoyer la requête ». */
  @Post("request")
  @HttpCode(200)
  @RelaysTheTestMode()
  @ApiOkResponse({ standardSchema: answer })
  sendTestRequest(
    @Param({ schema: applicationParams }) params: Params,
    @Body({ schema: testRequestSchema }) body: z.output<typeof testRequestSchema>,
  ) {
    return this.call(params, (target) =>
      this.admin.test(target, "request", {
        method: "POST",
        body,
        schema: adminTestAnswerSchema,
        timeoutMs: TEST_TIMEOUT_MS,
      }),
    );
  }

  private call<T>(params: Params, call: (target: AdminTarget) => Promise<T>) {
    const { applicationId, ...environment } = params;
    // A Dev marked protected keeps its data as its row writes do: the test mode starts runs,
    // calls its routes and resets its database. Asked once the environment is one the test mode
    // runs on (Staging and Production keep their own 403), before the app is asked anything.
    return this.health.test(environment, applicationId, call, () =>
      this.projects.refuseProtected(
        environment,
        "This environment is protected: the test mode, which starts runs, calls its routes and resets its data, does not run here",
      ),
    );
  }
}

type Params = z.output<typeof applicationParams>;
