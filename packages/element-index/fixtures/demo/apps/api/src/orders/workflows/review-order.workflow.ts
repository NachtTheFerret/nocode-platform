import { Inject } from "@nestjs/common";
import { type Db, orderItemsTable, ordersTable } from "@repo/db";
import { emit, Step, waitFor } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import { orderCancelledEvent } from "#src/orders/events/order-cancelled.event";
import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { orderReviewRequestedEvent } from "#src/orders/events/order-review-requested.event";
import { reviewDecidedEvent } from "#src/orders/events/review-decided.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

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
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    const decision = await waitFor(reviewDecidedEvent, {
      key: "decision",
      match: { order_id: input.order_id },
      timeout: "2d",
    });
    if (decision?.approved) {
      const items = await this.items(input.order_id);
      await this.approve(input, items);
    } else {
      await this.refund(input.payment_id);
      await this.cancel(input.order_id);
    }
  }

  @Step()
  async items(orderId: string) {
    const rows = await this.db
      .select()
      .from(orderItemsTable)
      .where(eq(orderItemsTable.order_id, orderId));
    return rows.map((row) => ({ product_id: row.product_id, quantity: row.quantity }));
  }

  @Step({ transactional: true })
  async approve(review: Input, items: { product_id: string; quantity: number }[]) {
    await this.db
      .update(ordersTable)
      .set({ status: "paid", payment_id: review.payment_id })
      .where(eq(ordersTable.id, review.order_id));
    await emit(orderPaidEvent, {
      order_id: review.order_id,
      payment_id: review.payment_id,
      items,
    });
  }

  @Step({ attempts: 5, backoff: "30s" })
  async refund(paymentId: string) {
    return httpRequest({
      method: "POST",
      url: `https://payments.example/charges/${paymentId}/refunds`,
    });
  }

  @Step({ transactional: true })
  async cancel(orderId: string) {
    await this.db
      .update(ordersTable)
      .set({ status: "cancelled" })
      .where(eq(ordersTable.id, orderId));
    await emit(orderCancelledEvent, { order_id: orderId, reason: "review" });
  }
}
