import { group, step, waitFor } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import type { z } from "zod";

import { userActivatedEvent } from "#src/accounts/events/user-activated.event";
import { userSignedUpEvent } from "#src/accounts/events/user-signed-up.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof userSignedUpEvent.schema>;

/** When to remind an account that is not active yet. */
const REMINDERS = ["1d", "3d", "7d"] as const;

/** A message of the mail service: in a step, it takes the idempotency key of the step. */
const mail = (to: string, template: string) =>
  httpRequest({ method: "POST", url: "https://mail.example/send", body: { to, template } });

@Workflow({
  slug: "onboarding",
  name: "Accueillir un nouveau compte",
  version: 1,
  trigger: { type: "event", event: userSignedUpEvent.name },
  input: userSignedUpEvent.schema,
  description: "Un message de bienvenue, puis des rappels tant que le compte n'est pas activé.",
  waits: ["user.activated"],
})
export class OnboardingWorkflow implements WorkflowRun<Input> {
  // Small steps, written in place: one line each, no method of their own.
  async run(input: Input) {
    await step("welcome", () => mail(input.email, "welcome"), { attempts: 3 });
    const activated = await waitFor(userActivatedEvent, {
      key: "activated",
      match: { user_id: input.user_id },
      timeout: "1d",
    });
    if (activated !== null) {
      await step("tips", () => mail(input.email, "first-steps"));
      return;
    }

    for (const [index, delay] of REMINDERS.entries()) {
      const late = await group(`reminders[${index}]`, async () => {
        await step("reminder", () => mail(input.email, "reminder"), { attempts: 2 });
        return waitFor(userActivatedEvent, {
          key: "activated",
          match: { user_id: input.user_id },
          timeout: delay,
        });
      });
      if (late !== null) {
        return;
      }
    }
    await step("goodbye", () => mail(input.email, "account-dormant"));
  }
}
