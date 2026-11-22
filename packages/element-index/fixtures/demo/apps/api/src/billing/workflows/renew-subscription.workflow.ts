import { subscriptionsTable } from "@repo/db";
import { type WorkflowContext, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq, sql } from "drizzle-orm";
import type { z } from "zod";

import { subscriptionDueEvent } from "#src/billing/events/subscription-due.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof subscriptionDueEvent.schema>;

/** A day between two tries: the bank of the customer gets time to answer. */
const TRIES = 3;

@Workflow({
  slug: "renew-subscription",
  name: "Renouveler un abonnement",
  version: 1,
  trigger: { type: "event", event: subscriptionDueEvent.name },
  input: subscriptionDueEvent.schema,
  description:
    "Prélève l'abonnement, jusqu'à trois fois à un jour d'écart, puis le suspend s'il n'est pas payé.",
  emits: ["payment.failed"],
})
export class RenewSubscriptionWorkflow implements WorkflowRun<Input> {
  async run(ctx: WorkflowContext, input: Input) {
    const subscription = await ctx.step("subscription", async () => {
      const [row] = await ctx.db
        .select()
        .from(subscriptionsTable)
        .where(eq(subscriptionsTable.id, input.subscription_id))
        .limit(1);
      if (!row) throw new WorkflowError(404, "Unknown subscription");
      return row;
    });
    if (subscription.status === "cancelled") {
      return { renewed: false };
    }

    let renewed = false;
    for (const attempt of Array.from({ length: TRIES }, (_, index) => index)) {
      const tryCtx = ctx.scope(`tries.${attempt}`);
      const charge = await tryCtx.step(
        "charge",
        (info) =>
          httpRequest(
            {
              method: "POST",
              url: "https://payments.example/charges",
              body: { amount: subscription.price_cents, customer: subscription.customer_email },
            },
            info,
          ),
        { onFailure: { action: "skip", value: { status: 0, body: null } } },
      );
      if (charge.status === 201) {
        await tryCtx.step(
          "extend",
          async () => {
            const months = subscription.plan === "yearly" ? 12 : 1;
            await ctx.db
              .update(subscriptionsTable)
              .set({
                failed_attempts: 0,
                renews_at: sql`${subscriptionsTable.renews_at} + make_interval(months => ${months})`,
              })
              .where(eq(subscriptionsTable.id, subscription.id));
          },
          { transactional: true },
        );
        renewed = true;
        break;
      }
      await tryCtx.emit("payment.failed", { subscription_id: subscription.id, attempt });
      if (attempt < TRIES - 1) {
        await tryCtx.sleep("cool_down", "1d");
      }
    }

    if (!renewed) {
      await ctx.step("suspend", async () => {
        await ctx.db
          .update(subscriptionsTable)
          .set({ status: "past_due", failed_attempts: TRIES })
          .where(eq(subscriptionsTable.id, subscription.id));
      });
    }
    return { renewed };
  }
}
