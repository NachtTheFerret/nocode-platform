import { Module } from "@nestjs/common";

import { paymentFailedEvent } from "#src/billing/events/payment-failed.event";
import { subscriptionDueEvent } from "#src/billing/events/subscription-due.event";
import { RenewSubscriptionWorkflow } from "#src/billing/workflows/renew-subscription.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [subscriptionDueEvent, paymentFailedEvent] })],
  providers: [RenewSubscriptionWorkflow],
})
export class BillingModule {}
