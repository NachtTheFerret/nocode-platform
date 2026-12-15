import { lookup } from "node:dns";

import { Module } from "@nestjs/common";

import { LOOKUP } from "#src/projects/addresses";
import { AdminClient } from "#src/projects/admin-client";
import { ApplicationsService } from "#src/projects/applications.service";
import { BranchCommits } from "#src/projects/branch-commits.service";
import { BranchesService } from "#src/projects/branches.service";
import { ConflictsService } from "#src/projects/conflicts.service";
import { ConnectionTestsController } from "#src/projects/connection-tests.controller";
import { DevController } from "#src/projects/dev.controller";
import { DevService } from "#src/projects/dev.service";
import { DraftsController } from "#src/projects/drafts.controller";
import { DraftsService } from "#src/projects/drafts.service";
import { EnvironmentHealthService } from "#src/projects/environment-health";
import { ExecutorClient } from "#src/projects/executor-client";
import { Formatter } from "#src/projects/formatter";
import { HiddenStatsService } from "#src/projects/hidden-stats.service";
import { JobsController } from "#src/projects/jobs.controller";
import { KeyVault } from "#src/projects/key-vault";
import { LanguageServerRelay } from "#src/projects/language-server.relay";
import { MergeRequestsController } from "#src/projects/merge-requests.controller";
import { MergeRequestsService } from "#src/projects/merge-requests.service";
import { ProjectsController } from "#src/projects/projects.controller";
import { ProjectsService } from "#src/projects/projects.service";
import { HostClient } from "#src/projects/repository-hosts";
import { RepositoryController } from "#src/projects/repository.controller";
import { RepositoryService } from "#src/projects/repository.service";
import { RunActionsController } from "#src/projects/run-actions.controller";
import { TestModeController } from "#src/projects/test-mode.controller";
import { ToolCodeService } from "#src/projects/tool-code.service";
import { ViewsService } from "#src/projects/views.service";

/**
 * The projects of the platform, their applications and environments, where each environment
 * deploys each application, and the runs those report; the repository of each, which the
 * executor holds.
 */
@Module({
  controllers: [
    ProjectsController,
    ConnectionTestsController,
    RepositoryController,
    DraftsController,
    JobsController,
    DevController,
    TestModeController,
    RunActionsController,
    MergeRequestsController,
  ],
  providers: [
    ProjectsService,
    ApplicationsService,
    HiddenStatsService,
    ViewsService,
    KeyVault,
    AdminClient,
    EnvironmentHealthService,
    ExecutorClient,
    Formatter,
    RepositoryService,
    HostClient,
    MergeRequestsService,
    BranchCommits,
    BranchesService,
    ConflictsService,
    ToolCodeService,
    DraftsService,
    DevService,
    LanguageServerRelay,
    { provide: LOOKUP, useValue: lookup },
  ],
})
export class ProjectsModule {}
