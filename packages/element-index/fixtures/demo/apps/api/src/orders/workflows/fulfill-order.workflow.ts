import { Inject } from "@nestjs/common";
import { type Db, ordersTable } from "@repo/db";
import { emit, group, rollback, sleep, Step, waitFor, WorkflowError } from "@repo/workflow";
import { httpRequest, type HttpResponse } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import { itemBackorderedEvent } from "#src/orders/events/item-backordered.event";
import { orderCompletedEvent } from "#src/orders/events/order-completed.event";
import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";
import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

type Input = z.output<typeof orderPaidEvent.schema>;
type Item = Input["items"][number];

@Workflow({
  slug: "fulfill-order",
  name: "Préparer et expédier une commande",
  version: 2,
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
  rollbackOnFailure: false,
  description:
    "Réserve chaque article en entrepôt, signale ceux qui manquent, fait l'étiquette, puis attend la livraison dix jours au plus.",
  emits: ["item.backordered", "order.completed"],
  waits: ["order.delivered"],
})
export class FulfillOrderWorkflow implements WorkflowRun<Input> {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    // The articles the warehouse lacks: the carrier leaves them out of the parcel.
    const missing: string[] = [];
    for (const [index, item] of input.items.entries()) {
      // Each article in a group of its own: its rollback frees only its own slot.
      await group(`items[${index}]`, async () => {
        try {
          const slot = await this.reserveSlot(item);
          if (slot.status === 409) {
            throw new WorkflowError(409, "Out of stock in the warehouse");
          }
        } catch {
          await rollback();
          await emit(itemBackorderedEvent, {
            order_id: input.order_id,
            product_id: item.product_id,
          });
          missing.push(item.product_id);
        } finally {
          await this.log(item.product_id, missing.length);
        }
      });
    }

    const label = await this.label(input.order_id, missing);
    await sleep("2h", { key: "pickupWindow" });

    const delivered = await waitFor(orderDeliveredEvent, {
      match: { order_id: input.order_id },
      timeout: "10d",
    });
    if (delivered === null) {
      await this.claim(label);
      throw new WorkflowError(504, "Never delivered");
    }

    await this.complete(input.order_id);
  }

  @Step({ attempts: 4, backoff: "5s", undo: "freeSlot" })
  async reserveSlot(item: Item) {
    return httpRequest({
      method: "POST",
      url: "https://warehouse.example/reservations",
      body: { product: item.product_id, quantity: item.quantity },
    });
  }

  @Step()
  async freeSlot(reserved: HttpResponse) {
    return httpRequest({
      method: "DELETE",
      url: `https://warehouse.example/reservations/${reserved.body.id}`,
    });
  }

  @Step()
  async log(product: string, missing: number) {
    return { product, missing };
  }

  @Step({ attempts: 3, backoff: "10s" })
  async label(orderId: string, leaveOut: string[]) {
    return httpRequest({
      method: "POST",
      url: "https://carrier.example/labels",
      body: { order: orderId, leave_out: leaveOut },
    });
  }

  @Step()
  async claim(label: HttpResponse) {
    return httpRequest({
      method: "POST",
      url: `https://carrier.example/labels/${label.body.id}/claims`,
    });
  }

  @Step({ transactional: true })
  async complete(orderId: string) {
    await this.db
      .update(ordersTable)
      .set({ status: "delivered" })
      .where(eq(ordersTable.id, orderId));
    await emit(orderCompletedEvent, { order_id: orderId });
  }
}
