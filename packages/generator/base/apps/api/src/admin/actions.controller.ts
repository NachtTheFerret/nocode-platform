import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  RequestMethod,
  SerializeOptions,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { type Engine, RunActionError } from "@repo/workflow";
import { RUN_STATUSES } from "@repo/workflow/admin";
import { z } from "zod";

import { AdminKeyGuard } from "#src/admin/admin.guard";
import { ENGINE, WORKFLOW_CATALOG, type WorkflowCatalog } from "#src/workflows/workflows.module";

/**
 * The actions of the console, which it sends from a page of another site for Local: the
 * protection against cross-site writes lets them through in development. The key protects them,
 * which no other page knows, as it protects the reads.
 */
export const RUN_ACTIONS = [
  { path: "admin/v1/runs/:id/cancel", method: RequestMethod.POST },
  { path: "admin/v1/runs/:id/pause", method: RequestMethod.POST },
  { path: "admin/v1/runs/:id/resume", method: RequestMethod.POST },
  { path: "admin/v1/runs/:id/retry", method: RequestMethod.POST },
  { path: "admin/v1/runs/:id/relaunch", method: RequestMethod.POST },
  { path: "admin/v1/workflows/:slug/enabled", method: RequestMethod.PUT },
];

const runParams = z.object({ id: z.uuid() });
const workflowParams = z.object({ slug: z.string().min(1).max(200) });

const actedResponse = z
  .object({
    id: z.uuid(),
    status: z.enum(RUN_STATUSES),
    /** Paused or cancelled while its step in flight finishes: it stops before the next one. */
    stopping: z.boolean(),
  })
  .meta({ id: "AdminRunActed" });
const relaunchedResponse = z.object({ id: z.uuid() }).meta({ id: "AdminRunRelaunched" });

const enabledBody = z.object({ enabled: z.boolean() });
const enabledResponse = z
  .object({ slug: z.string(), enabled: z.boolean() })
  .meta({ id: "AdminWorkflowEnabled" });

/**
 * What the operator does to the runs of this app's workflows (revision 10): cancel,
 * pause and resume a run, retry a failed one, relaunch one with the same input, cut a workflow and
 * let it go on again. A run in flight finishes its step first. An action already done changes
 * nothing; one that does not apply is a 409 that says why.
 */
@ApiTags("admin")
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "No key, or another one than ADMIN_API_KEY" })
@ApiNotFoundResponse({
  description: "A run or a workflow of another app, or none of this id; or no ADMIN_API_KEY",
})
@UseGuards(AdminKeyGuard)
@Controller("admin/v1")
export class AdminActionsController {
  constructor(
    @Inject(ENGINE) private readonly engine: Engine,
    @Inject(WORKFLOW_CATALOG) private readonly catalog: WorkflowCatalog,
  ) {}

  /** « Annuler »: nothing is undone. */
  @Post("runs/:id/cancel")
  @HttpCode(200)
  @SerializeOptions({ schema: actedResponse })
  @ApiOkResponse({ standardSchema: actedResponse })
  @ApiConflictResponse({ description: "The run is over" })
  adminCancelRun(@Param({ schema: runParams }) { id }: z.output<typeof runParams>) {
    return this.act(id, () => this.engine.actions.cancel(id));
  }

  /** « Mettre en pause »: until it is resumed. */
  @Post("runs/:id/pause")
  @HttpCode(200)
  @SerializeOptions({ schema: actedResponse })
  @ApiOkResponse({ standardSchema: actedResponse })
  @ApiConflictResponse({ description: "The run is over" })
  adminPauseRun(@Param({ schema: runParams }) { id }: z.output<typeof runParams>) {
    return this.act(id, () => this.engine.actions.pause(id));
  }

  /** « Reprendre »: due at once, or going on if its step in flight has not finished. */
  @Post("runs/:id/resume")
  @HttpCode(200)
  @SerializeOptions({ schema: actedResponse })
  @ApiOkResponse({ standardSchema: actedResponse })
  @ApiConflictResponse({ description: "The run is not paused" })
  adminResumeRun(@Param({ schema: runParams }) { id }: z.output<typeof runParams>) {
    return this.act(id, () => this.engine.actions.resume(id));
  }

  /** « Réessayer »: a failed run, from its step that failed. */
  @Post("runs/:id/retry")
  @HttpCode(200)
  @SerializeOptions({ schema: actedResponse })
  @ApiOkResponse({ standardSchema: actedResponse })
  @ApiConflictResponse({
    description:
      "The run did not fail, handled its failure, or is of a version this app no longer has",
  })
  adminRetryRun(@Param({ schema: runParams }) { id }: z.output<typeof runParams>) {
    return this.act(id, () => this.engine.actions.retry(id));
  }

  /** « Relancer avec la même entrée »: a new run, at the current version of its workflow. */
  @Post("runs/:id/relaunch")
  @SerializeOptions({ schema: relaunchedResponse })
  @ApiCreatedResponse({ standardSchema: relaunchedResponse })
  @ApiBadRequestResponse({ description: "An input the current version of its workflow refuses" })
  @ApiConflictResponse({ description: "Its workflow is cut" })
  async adminRelaunchRun(@Param({ schema: runParams }) { id }: z.output<typeof runParams>) {
    try {
      return { id: await this.engine.actions.relaunch(id) };
    } catch (error) {
      throw refusalOf(error);
    }
  }

  /** « Couper » and « Réactiver »: a cut workflow takes no new run. Not a workflow of a route. */
  @Put("workflows/:slug/enabled")
  @SerializeOptions({ schema: enabledResponse })
  @ApiOkResponse({ standardSchema: enabledResponse })
  @ApiBadRequestResponse({ description: "A body without `enabled`" })
  @ApiConflictResponse({ description: "A workflow of a route" })
  async adminSetWorkflowEnabled(
    @Param({ schema: workflowParams }) { slug }: z.output<typeof workflowParams>,
    @Body({ schema: enabledBody }) { enabled }: z.output<typeof enabledBody>,
  ) {
    // Not the engine's: a workflow of a route that never was durable runs in its requests alone.
    const current = [...this.catalog.definitions.values()]
      .filter((definition) => definition.slug === slug)
      .toSorted((a, b) => b.version - a.version)[0];
    if (current?.trigger.type === "http") {
      throw new ConflictException(
        `${slug} runs in the requests of its route, and is not disabled: remove its route`,
      );
    }
    try {
      return { slug, enabled: await this.engine.actions.setEnabled(slug, enabled) };
    } catch (error) {
      throw refusalOf(error);
    }
  }

  private async act(id: string, action: () => Promise<{ status: string; stopping: boolean }>) {
    try {
      return { id, ...(await action()) };
    } catch (error) {
      throw refusalOf(error);
    }
  }
}

/** A refusal of the engine as an answer: what the action does not apply to says why. */
function refusalOf(error: unknown) {
  if (error instanceof RunActionError) {
    return error.status === 404
      ? new NotFoundException(error.message)
      : new ConflictException(error.message);
  }
  if (error instanceof z.ZodError) {
    return new BadRequestException(error.issues.map((issue) => issue.message).join("; "));
  }
  return error;
}
