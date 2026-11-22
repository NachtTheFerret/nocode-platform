import type { WorkflowContext } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import type { z } from "zod";

import { userSignedUpEvent } from "#src/accounts/events/user-signed-up.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof userSignedUpEvent.schema>;

/** When to remind an account that is not active yet. */
const REMINDERS = ["1d", "3d", "7d"] as const;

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
  async run(ctx: WorkflowContext, input: Input) {
    const send = (template: string) => (info: { idempotencyKey: string; attempt: number }) =>
      httpRequest(
        { method: "POST", url: "https://mail.example/send", body: { to: input.email, template } },
        info,
      );

    await ctx.step("welcome", send("welcome"), { attempts: 3 });
    const activated = await ctx.waitFor("activated", "user.activated", {
      match: { user_id: input.user_id },
      timeout: "1d",
    });
    if (activated !== null) {
      await ctx.step("tips", send("first-steps"));
      return;
    }

    for (const [index, delay] of REMINDERS.entries()) {
      const reminderCtx = ctx.scope(`reminders.${index}`);
      await reminderCtx.step("reminder", send("reminder"), { attempts: 2 });
      const late = await reminderCtx.waitFor("activated", "user.activated", {
        match: { user_id: input.user_id },
        timeout: delay,
      });
      if (late !== null) {
        return;
      }
    }
    await ctx.step("goodbye", send("account-dormant"));
  }
}
