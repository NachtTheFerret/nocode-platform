import { Inject } from "@nestjs/common";
import { type Db, ordersTable } from "@repo/db";
import { Step, waitFor, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";
import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

type Input = z.output<typeof orderPaidEvent.schema>;

/** Version 1, kept for its runs under way: version 2 reserves each article first. */
@Workflow({
  slug: "fulfill-order",
  name: "Préparer et expédier une commande",
  version: 1,
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
  waits: ["order.delivered"],
})
export class FulfillOrderWorkflowV1 implements WorkflowRun<Input> {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    await this.label(input.order_id);
    const delivered = await waitFor(orderDeliveredEvent, {
      match: { order_id: input.order_id },
      timeout: "7d",
    });
    if (delivered === null) {
      throw new WorkflowError(504, "Never delivered");
    }
    await this.complete(input.order_id);
  }

  @Step({ attempts: 3 })
  async label(orderId: string) {
    return httpRequest({
      method: "POST",
      url: "https://carrier.example/labels",
      body: { order: orderId },
    });
  }

  @Step({ transactional: true })
  async complete(orderId: string) {
    await this.db
      .update(ordersTable)
      .set({ status: "delivered" })
      .where(eq(ordersTable.id, orderId));
  }
}
