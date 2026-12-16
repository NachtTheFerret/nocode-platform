import {
  applyDecorators,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  SerializeOptions,
  UseFilters,
} from "@nestjs/common";
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import { deployDevSchema, devStateSchema, jobSchema, repositoryErrorSchema } from "@repo/schemas";
import { z } from "zod";

import { DevService } from "#src/projects/dev.service";
import { EnvironmentHealthService } from "#src/projects/environment-health";
import { ExecutorErrorFilter } from "#src/projects/executor-client";

const environmentParams = z.object({ projectId: z.uuid(), environmentId: z.uuid() });

const error = repositoryErrorSchema;

const OnDev = () =>
  applyDecorators(
    ApiParam({ name: "projectId", required: true, schema: { type: "string", format: "uuid" } }),
    ApiParam({
      name: "environmentId",
      required: true,
      schema: { type: "string", format: "uuid" },
    }),
    ApiBadRequestResponse({ description: "An id that is no uuid", standardSchema: error }),
    ApiNotFoundResponse({
      description: "No such project or environment, or one the tool does not deploy",
      standardSchema: error,
    }),
    ApiServiceUnavailableResponse({
      description: "The executor does not answer, or has no bases for Dev",
      standardSchema: error,
    }),
  );

/**
 * Dev (ADR 0020): the environment the executor deploys at each commit on its branch. What it
 * runs and how, and a deploy asked by hand.
 */
@ApiTags("projects")
@UseFilters(ExecutorErrorFilter)
@Controller("projects/:projectId/environments/:environmentId/dev")
export class DevController {
  constructor(
    @Inject(DevService) private readonly dev: DevService,
    @Inject(EnvironmentHealthService) private readonly health: EnvironmentHealthService,
  ) {}

  /** The commit Dev runs, the head of its branch, its latest deploy, and each application. */
  @Get()
  @OnDev()
  @SerializeOptions({ schema: devStateSchema })
  @ApiOkResponse({ standardSchema: devStateSchema.meta({ id: "DevState" }) })
  readDev(@Param({ schema: environmentParams }) params: z.output<typeof environmentParams>) {
    return this.dev.state(params.projectId, params.environmentId);
  }

  /** Deploys Dev again from the head of its branch: 202, and the job to follow. */
  @Post("deploy")
  @HttpCode(202)
  @OnDev()
  @SerializeOptions({ schema: jobSchema })
  @ApiAcceptedResponse({ standardSchema: jobSchema })
  async deployDev(
    @Param({ schema: environmentParams }) params: z.output<typeof environmentParams>,
    @Body({ schema: deployDevSchema }) { anyway }: z.output<typeof deployDevSchema>,
  ) {
    try {
      return await this.dev.deployNow(params.projectId, params.environmentId, { anyway });
    } finally {
      // Its addresses and keys written again: the health read with the old ones is not shared.
      this.health.forgetHealth(params.environmentId);
    }
  }
}
