import { Module } from "@nestjs/common";

import { legacySyncRequestedEvent } from "#src/events/legacy-sync-requested.event";
import { reportRequestedEvent } from "#src/events/report-requested.event";
import { NightlyReportWorkflow } from "#src/workflows/nightly-report.workflow";
import { PromoteProductsWorkflow } from "#src/workflows/promote-products.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [
    WorkflowsModule.forFeature({ events: [reportRequestedEvent, legacySyncRequestedEvent] }),
  ],
  providers: [NightlyReportWorkflow, PromoteProductsWorkflow],
})
export class OpsModule {}
