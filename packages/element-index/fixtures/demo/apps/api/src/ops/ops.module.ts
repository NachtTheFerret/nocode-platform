import { Module } from "@nestjs/common";

import { legacySyncRequestedEvent } from "#src/ops/events/legacy-sync-requested.event";
import { reportRequestedEvent } from "#src/ops/events/report-requested.event";
import { NightlyReportWorkflow } from "#src/ops/workflows/nightly-report.workflow";
import { PromoteProductsWorkflow } from "#src/ops/workflows/promote-products.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [
    WorkflowsModule.forFeature({ events: [reportRequestedEvent, legacySyncRequestedEvent] }),
  ],
  providers: [NightlyReportWorkflow, PromoteProductsWorkflow],
})
export class OpsModule {}
