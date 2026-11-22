import { Module } from "@nestjs/common";

import { userActivatedEvent } from "#src/events/user-activated.event";
import { userSignedUpEvent } from "#src/events/user-signed-up.event";
import { OnboardingWorkflow } from "#src/workflows/onboarding.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [userSignedUpEvent, userActivatedEvent] })],
  providers: [OnboardingWorkflow],
})
export class AccountsModule {}
