import {
  applyDecorators,
  Body,
  Controller,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  UseFilters,
} from "@nestjs/common";
import {
  ApiFailedDependencyResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import type { AdminTarget } from "@repo/environment-reader";
import {
  adminRunActedSchema,
  adminRunRelaunchedSchema,
  adminWorkflowEnabledSchema,
  environmentErrorSchema,
  type RunAction,
  workflowEnabledBodySchema,
} from "@repo/schemas";
import { z } from "zod";

import { AdminClient, EnvironmentErrorFilter } from "#src/projects/admin-client";
import { EnvironmentHealthService } from "#src/projects/environment-health";

const applicationParams = z.object({
  projectId: z.uuid(),
  environmentId: z.uuid(),
  applicationId: z.uuid(),
});
const runParams = applicationParams.extend({ runId: z.uuid() });
const workflowParams = applicationParams.extend({ workflow: z.string().min(1).max(200) });

const acted = adminRunActedSchema.meta({ id: "RunActed" });

/**
 * A route that relays an action of the operator (revision 10, ADR 0028) to the API of the
 * environment that runs the workflow: the console says which. Local answers it from the browser.
 */
const RelaysAnAction = (...more: string[]) =>
  applyDecorators(
    ...["projectId", "environmentId", "applicationId", ...more].map((name) =>
      ApiParam({
        name,
        required: true,
        schema: name === "workflow" ? { type: "string" } : { type: "string", format: "uuid" },
      }),
    ),
    ApiBadRequestResponse({ description: "An id or a body that is invalid" }),
    ApiNotFoundResponse({
      description:
        "No such project, environment or API deployed in it; or a run or a workflow the app does not run",
    }),
    ApiConflictResponse({
      description:
        "Local, which the browser reads; or a run or a workflow the action does not apply to, with why",
    }),
    ApiFailedDependencyResponse({
      description:
        "The environment does not answer, refuses the key, answers otherwise, or is older than revision 10 (outdated)",
      standardSchema: environmentErrorSchema.meta({ id: "EnvironmentError" }),
    }),
  );

/**
 * The actions of the operator on the runs and the workflows of an API of an environment, relayed
 * with the key the platform keeps: cancel, pause, resume, retry, relaunch, cut and let go on
 * again. Each is sent once. Protected environments ask the console for a named confirmation, not
 * the platform: the admin API serves them everywhere (ADR 0028).
 */
@ApiTags("projects")
@UseFilters(EnvironmentErrorFilter)
@Controller("projects/:projectId/environments/:environmentId/applications/:applicationId")
export class RunActionsController {
  constructor(
    @Inject(EnvironmentHealthService) private readonly health: EnvironmentHealthService,
    @Inject(AdminClient) private readonly admin: AdminClient,
  ) {}

  /** « Annuler »: nothing is undone; a run in flight finishes its step first. */
  @Post("runs/:runId/cancel")
  @HttpCode(200)
  @RelaysAnAction("runId")
  @ApiOkResponse({ standardSchema: acted })
  cancelRun(@Param({ schema: runParams }) params: RunParams) {
    return this.act(params, "cancel");
  }

  /** « Mettre en pause »: a run in flight finishes its step first. */
  @Post("runs/:runId/pause")
  @HttpCode(200)
  @RelaysAnAction("runId")
  @ApiOkResponse({ standardSchema: acted })
  pauseRun(@Param({ schema: runParams }) params: RunParams) {
    return this.act(params, "pause");
  }

  /** « Reprendre ». */
  @Post("runs/:runId/resume")
  @HttpCode(200)
  @RelaysAnAction("runId")
  @ApiOkResponse({ standardSchema: acted })
  resumeRun(@Param({ schema: runParams }) params: RunParams) {
    return this.act(params, "resume");
  }

  /** « Réessayer »: a failed run, from its step that failed. */
  @Post("runs/:runId/retry")
  @HttpCode(200)
  @RelaysAnAction("runId")
  @ApiOkResponse({ standardSchema: acted })
  retryRun(@Param({ schema: runParams }) params: RunParams) {
    return this.act(params, "retry");
  }

  /** « Relancer avec la même entrée »: a new run, whose id it gives. */
  @Post("runs/:runId/relaunch")
  @RelaysAnAction("runId")
  @ApiCreatedResponse({
    standardSchema: adminRunRelaunchedSchema.meta({ id: "RunRelaunched" }),
  })
  relaunchRun(@Param({ schema: runParams }) params: RunParams) {
    return this.call(params, (target) =>
      this.admin.act(target, `runs/${params.runId}/relaunch`, {
        schema: adminRunRelaunchedSchema,
      }),
    );
  }

  /** « Couper » and « Réactiver »: whether the workflow takes new runs. */
  @Put("workflows/:workflow/enabled")
  @RelaysAnAction("workflow")
  @ApiOkResponse({
    standardSchema: adminWorkflowEnabledSchema.meta({ id: "WorkflowEnabled" }),
  })
  setWorkflowEnabled(
    @Param({ schema: workflowParams }) params: z.output<typeof workflowParams>,
    @Body({ schema: workflowEnabledBodySchema }) body: z.output<typeof workflowEnabledBodySchema>,
  ) {
    return this.call(params, (target) =>
      this.admin.act(target, `workflows/${encodeURIComponent(params.workflow)}/enabled`, {
        method: "PUT",
        body,
        schema: adminWorkflowEnabledSchema,
      }),
    );
  }

  private act(params: RunParams, action: RunAction) {
    return this.call(params, (target) =>
      this.admin.act(target, `runs/${params.runId}/${action}`, { schema: adminRunActedSchema }),
    );
  }

  private call<T>(
    params: z.output<typeof applicationParams>,
    call: (target: AdminTarget) => Promise<T>,
  ) {
    const { applicationId, ...environment } = params;
    return this.health.application(environment, applicationId, call);
  }
}

type RunParams = z.output<typeof runParams>;
