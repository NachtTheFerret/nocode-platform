import { Inject } from "@nestjs/common";
import { type Db, ordersTable } from "@repo/db";
import { emit, sleep, Step, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import { orderCancelledEvent } from "#src/orders/events/order-cancelled.event";
import { orderRefundFailedEvent } from "#src/orders/events/order-refund-failed.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

type Input = z.output<typeof orderCancelledEvent.schema>;
type Order = typeof ordersTable.$inferSelect;
type Status = Order["status"];

@Workflow({
  slug: "cancel-order",
  name: "Annuler une commande",
  version: 1,
  trigger: { type: "event", event: orderCancelledEvent.name },
  input: orderCancelledEvent.schema,
  description:
    "Selon où en est la commande : rien à rendre, un remboursement, ou un colis à intercepter.",
  emits: ["order.refund_failed"],
})
export class CancelOrderWorkflow implements WorkflowRun<Input> {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    const order = await this.order(input.order_id);

    if (order.status === "pending") {
      await this.mark(order.id, "cancelled");
    } else if (order.status === "paid" || order.status === "review") {
      try {
        await this.refundPayment(order);
        await this.mark(order.id, "refunded");
      } catch {
        await emit(orderRefundFailedEvent, { order_id: order.id });
        throw new WorkflowError(502, "Refund failed");
      }
    } else if (order.status === "shipped") {
      await this.intercept(order.id);
      await sleep("3d", { key: "returnWindow" });
    } else {
      throw new WorkflowError(409, "Too late to cancel");
    }
  }

  @Step()
  async order(orderId: string) {
    const [row] = await this.db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);
    if (!row) throw new WorkflowError(404, "Unknown order");
    return row;
  }

  @Step({ transactional: true })
  async mark(orderId: string, status: Status) {
    await this.db.update(ordersTable).set({ status }).where(eq(ordersTable.id, orderId));
  }

  @Step({ attempts: 5, backoff: "1m" })
  async refundPayment(order: Order) {
    return httpRequest({
      method: "POST",
      url: `https://payments.example/charges/${order.payment_id}/refunds`,
    });
  }

  @Step({ attempts: 2 })
  async intercept(orderId: string) {
    return httpRequest({
      method: "POST",
      url: "https://carrier.example/interceptions",
      body: { order: orderId },
    });
  }
}
