import { ordersTable } from "@repo/db";
import { type WorkflowContext, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import { orderCancelledEvent } from "#src/orders/events/order-cancelled.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof orderCancelledEvent.schema>;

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
  async run(ctx: WorkflowContext, input: Input) {
    const order = await ctx.step("order", async () => {
      const [row] = await ctx.db
        .select()
        .from(ordersTable)
        .where(eq(ordersTable.id, input.order_id))
        .limit(1);
      if (!row) throw new WorkflowError(404, "Unknown order");
      return row;
    });

    if (order.status === "pending") {
      await ctx.step("forget", async () => {
        await ctx.db
          .update(ordersTable)
          .set({ status: "cancelled" })
          .where(eq(ordersTable.id, order.id));
      });
    } else if (order.status === "paid" || order.status === "review") {
      await ctx.try("refund", {
        steps: async (refundCtx) => {
          await refundCtx.step(
            "refund_payment",
            (info) =>
              httpRequest(
                {
                  method: "POST",
                  url: `https://payments.example/charges/${order.payment_id}/refunds`,
                },
                info,
              ),
            { attempts: 5, backoff: "1m" },
          );
          await refundCtx.step("mark_refunded", async () => {
            await ctx.db
              .update(ordersTable)
              .set({ status: "refunded" })
              .where(eq(ordersTable.id, order.id));
          });
        },
        catch: async (catchCtx) => {
          await catchCtx.emit("order.refund_failed", { order_id: order.id });
          throw new WorkflowError(502, "Refund failed");
        },
      });
    } else if (order.status === "shipped") {
      await ctx.step(
        "intercept",
        (info) =>
          httpRequest(
            {
              method: "POST",
              url: "https://carrier.example/interceptions",
              body: { order: order.id },
            },
            info,
          ),
        { attempts: 2 },
      );
      await ctx.sleep("return_window", "3d");
    } else {
      throw new WorkflowError(409, "Too late to cancel");
    }
  }
}
