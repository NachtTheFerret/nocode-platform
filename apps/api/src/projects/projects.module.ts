import { lookup } from "node:dns";

import { Module } from "@nestjs/common";

import { LOOKUP } from "#src/projects/addresses";
import { AdminClient } from "#src/projects/admin-client";
import { ConnectionTestsController } from "#src/projects/connection-tests.controller";
import { EnvironmentHealthService } from "#src/projects/environment-health";
import { ExecutorClient } from "#src/projects/executor-client";
import { KeyVault } from "#src/projects/key-vault";
import { ProjectsController } from "#src/projects/projects.controller";
import { ProjectsService } from "#src/projects/projects.service";
import { RepositoryController } from "#src/projects/repository.controller";
import { RepositoryService } from "#src/projects/repository.service";
import { ViewsService } from "#src/projects/views.service";

/**
 * The projects of the platform, their applications and environments, where each environment
 * deploys each application, and the runs those report; the repository of each, which the
 * executor holds.
 */
@Module({
  controllers: [ProjectsController, ConnectionTestsController, RepositoryController],
  providers: [
    ProjectsService,
    ViewsService,
    KeyVault,
    AdminClient,
    EnvironmentHealthService,
    ExecutorClient,
    RepositoryService,
    { provide: LOOKUP, useValue: lookup },
  ],
})
export class ProjectsModule {}
