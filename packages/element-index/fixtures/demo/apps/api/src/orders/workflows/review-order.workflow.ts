import { orderItemsTable, ordersTable } from "@repo/db";
import type { WorkflowContext } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import { orderReviewRequestedEvent } from "#src/orders/events/order-review-requested.event";
import type { reviewDecidedEvent } from "#src/orders/events/review-decided.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof orderReviewRequestedEvent.schema>;

@Workflow({
  slug: "review-order",
  name: "Faire vérifier un paiement à risque",
  version: 1,
  trigger: { type: "event", event: orderReviewRequestedEvent.name },
  input: orderReviewRequestedEvent.schema,
  description: "Attend la décision d'une personne, deux jours au plus, puis confirme ou rembourse.",
  emits: ["order.paid", "order.cancelled"],
  waits: ["review.decided"],
})
export class ReviewOrderWorkflow implements WorkflowRun<Input> {
  async run(ctx: WorkflowContext, input: Input) {
    const decision = await ctx.waitFor<z.output<typeof reviewDecidedEvent.schema>>(
      "decision",
      "review.decided",
      { match: { order_id: input.order_id }, timeout: "2d" },
    );
    if (decision?.approved) {
      const items = await ctx.step("items", async () =>
        ctx.db.select().from(orderItemsTable).where(eq(orderItemsTable.order_id, input.order_id)),
      );
      await ctx.step(
        "approve",
        async () => {
          await ctx.db
            .update(ordersTable)
            .set({ status: "paid", payment_id: input.payment_id })
            .where(eq(ordersTable.id, input.order_id));
          await ctx.emit("order.paid", {
            order_id: input.order_id,
            payment_id: input.payment_id,
            items: items.map((item) => ({ product_id: item.product_id, quantity: item.quantity })),
          });
        },
        { transactional: true },
      );
    } else {
      await ctx.step(
        "refund",
        (info) =>
          httpRequest(
            { method: "POST", url: `https://payments.example/charges/${input.payment_id}/refunds` },
            info,
          ),
        { attempts: 5, backoff: "30s" },
      );
      await ctx.step(
        "cancel",
        async () => {
          await ctx.db
            .update(ordersTable)
            .set({ status: "cancelled" })
            .where(eq(ordersTable.id, input.order_id));
          await ctx.emit("order.cancelled", { order_id: input.order_id, reason: "review" });
        },
        { transactional: true },
      );
    }
  }
}
