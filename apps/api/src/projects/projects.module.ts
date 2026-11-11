import { lookup } from "node:dns";

import { Module } from "@nestjs/common";

import { LOOKUP } from "#src/projects/addresses";
import { AdminClient } from "#src/projects/admin-client";
import { KeyVault } from "#src/projects/key-vault";
import { ProjectsController } from "#src/projects/projects.controller";
import { ProjectsService } from "#src/projects/projects.service";

/** The projects of the platform, their environments, and the runs those report. */
@Module({
  controllers: [ProjectsController],
  providers: [ProjectsService, KeyVault, AdminClient, { provide: LOOKUP, useValue: lookup }],
})
export class ProjectsModule {}
