import { Module } from "@nestjs/common";

import { paymentFailedEvent } from "#src/billing/payment-failed.event";
import { RenewSubscriptionWorkflow } from "#src/billing/renew-subscription.workflow";
import { subscriptionDueEvent } from "#src/billing/subscription-due.event";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [subscriptionDueEvent, paymentFailedEvent] })],
  providers: [RenewSubscriptionWorkflow],
})
export class BillingModule {}
