import { Inject } from "@nestjs/common";
import { type Db, subscriptionsTable } from "@repo/db";
import { emit, group, sleep, Step, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq, sql } from "drizzle-orm";
import type { z } from "zod";

import { paymentFailedEvent } from "#src/billing/events/payment-failed.event";
import { subscriptionDueEvent } from "#src/billing/events/subscription-due.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

type Input = z.output<typeof subscriptionDueEvent.schema>;
type Subscription = typeof subscriptionsTable.$inferSelect;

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
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    const subscription = await this.subscription(input.subscription_id);
    if (subscription.status === "cancelled") {
      return { renewed: false };
    }

    for (const attempt of Array.from({ length: TRIES }, (_, index) => index)) {
      const paid = await group(`tries[${attempt}]`, async () => {
        const charge = await this.charge(subscription);
        if (charge.status === 201) {
          await this.extend(subscription);
          return true;
        }
        await emit(paymentFailedEvent, { subscription_id: subscription.id, attempt });
        if (attempt < TRIES - 1) {
          await sleep("1d", { key: "coolDown" });
        }
        return false;
      });
      if (paid) {
        return { renewed: true };
      }
    }

    await this.suspend(subscription.id);
    return { renewed: false };
  }

  @Step()
  async subscription(id: string) {
    const [row] = await this.db
      .select()
      .from(subscriptionsTable)
      .where(eq(subscriptionsTable.id, id))
      .limit(1);
    if (!row) throw new WorkflowError(404, "Unknown subscription");
    return row;
  }

  /** A refused or failed charge is no failure of the run: the next try comes a day later. */
  @Step({ onFailure: { action: "skip", value: { status: 0, body: null } } })
  async charge(subscription: Subscription) {
    return httpRequest({
      method: "POST",
      url: "https://payments.example/charges",
      body: { amount: subscription.price_cents, customer: subscription.customer_email },
    });
  }

  @Step({ transactional: true })
  async extend(subscription: Subscription) {
    const months = subscription.plan === "yearly" ? 12 : 1;
    await this.db
      .update(subscriptionsTable)
      .set({
        failed_attempts: 0,
        renews_at: sql`${subscriptionsTable.renews_at} + make_interval(months => ${months})`,
      })
      .where(eq(subscriptionsTable.id, subscription.id));
  }

  @Step({ transactional: true })
  async suspend(id: string) {
    await this.db
      .update(subscriptionsTable)
      .set({ status: "past_due", failed_attempts: TRIES })
      .where(eq(subscriptionsTable.id, id));
  }
}
