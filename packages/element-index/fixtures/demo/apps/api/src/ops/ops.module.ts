import { Module } from "@nestjs/common";

import { legacySyncRequestedEvent } from "#src/ops/legacy-sync-requested.event";
import { NightlyReportWorkflow } from "#src/ops/nightly-report.workflow";
import { PromoteProductsWorkflow } from "#src/ops/promote-products.workflow";
import { reportRequestedEvent } from "#src/ops/report-requested.event";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [
    WorkflowsModule.forFeature({ events: [reportRequestedEvent, legacySyncRequestedEvent] }),
  ],
  providers: [NightlyReportWorkflow, PromoteProductsWorkflow],
})
export class OpsModule {}
