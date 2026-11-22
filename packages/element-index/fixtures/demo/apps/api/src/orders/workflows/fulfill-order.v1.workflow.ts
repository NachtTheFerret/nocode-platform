import { ordersTable } from "@repo/db";
import { type WorkflowContext, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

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
  async run(ctx: WorkflowContext, input: Input) {
    await ctx.step(
      "label",
      (info) =>
        httpRequest(
          {
            method: "POST",
            url: "https://carrier.example/labels",
            body: { order: input.order_id },
          },
          info,
        ),
      { attempts: 3 },
    );
    const delivered = await ctx.waitFor("delivered", "order.delivered", {
      match: { order_id: input.order_id },
      timeout: "7d",
    });
    if (delivered === null) {
      throw new WorkflowError(504, "Never delivered");
    }
    await ctx.step("complete", async () => {
      await ctx.db
        .update(ordersTable)
        .set({ status: "delivered" })
        .where(eq(ordersTable.id, input.order_id));
    });
  }
}
