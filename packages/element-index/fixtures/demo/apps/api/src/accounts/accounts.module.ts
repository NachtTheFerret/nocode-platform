import { Module } from "@nestjs/common";

import { OnboardingWorkflow } from "#src/accounts/onboarding.workflow";
import { userActivatedEvent } from "#src/accounts/user-activated.event";
import { userSignedUpEvent } from "#src/accounts/user-signed-up.event";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [userSignedUpEvent, userActivatedEvent] })],
  providers: [OnboardingWorkflow],
})
export class AccountsModule {}
