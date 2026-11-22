import { Module } from "@nestjs/common";

import { userActivatedEvent } from "#src/accounts/events/user-activated.event";
import { userSignedUpEvent } from "#src/accounts/events/user-signed-up.event";
import { OnboardingWorkflow } from "#src/accounts/workflows/onboarding.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [userSignedUpEvent, userActivatedEvent] })],
  providers: [OnboardingWorkflow],
})
export class AccountsModule {}
