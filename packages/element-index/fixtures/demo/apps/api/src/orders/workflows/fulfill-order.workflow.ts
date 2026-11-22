import { ordersTable } from "@repo/db";
import { type WorkflowContext, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import type { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";
import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof orderPaidEvent.schema>;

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
  async run(ctx: WorkflowContext, input: Input) {
    // The articles the warehouse lacks: the carrier leaves them out of the parcel.
    const missing: string[] = [];
    for (const [index, item] of input.items.entries()) {
      const itemCtx = ctx.scope(`items.${index}`);
      await itemCtx.try("pick", {
        steps: async (pickCtx) => {
          const slot = await pickCtx.step(
            "reserve_slot",
            (info) =>
              httpRequest(
                {
                  method: "POST",
                  url: "https://warehouse.example/reservations",
                  body: { product: item.product_id, quantity: item.quantity },
                },
                info,
              ),
            {
              attempts: 4,
              backoff: "5s",
              undo: async (undoCtx, reserved) => {
                await undoCtx.step("free_slot", (info) =>
                  httpRequest(
                    {
                      method: "DELETE",
                      url: `https://warehouse.example/reservations/${reserved.body.id}`,
                    },
                    info,
                  ),
                );
              },
            },
          );
          if (slot.status === 409) {
            throw new WorkflowError(409, "Out of stock in the warehouse");
          }
        },
        catch: async (catchCtx) => {
          await catchCtx.rollback({ scope: "block" });
          await catchCtx.emit("item.backordered", {
            order_id: input.order_id,
            product_id: item.product_id,
          });
          missing.push(item.product_id);
        },
        finally: async (finallyCtx) => {
          await finallyCtx.step("log", async () => ({
            product: item.product_id,
            missing: missing.length,
          }));
        },
      });
    }

    const label = await ctx.step(
      "label",
      (info) =>
        httpRequest(
          {
            method: "POST",
            url: "https://carrier.example/labels",
            body: { order: input.order_id, leave_out: missing },
          },
          info,
        ),
      { attempts: 3, backoff: "10s" },
    );
    await ctx.sleep("pickup_window", "2h");

    const delivered = await ctx.waitFor<z.output<typeof orderDeliveredEvent.schema>>(
      "delivered",
      "order.delivered",
      { match: { order_id: input.order_id }, timeout: "10d" },
    );
    if (delivered === null) {
      await ctx.step("claim", (info) =>
        httpRequest(
          { method: "POST", url: `https://carrier.example/labels/${label.body.id}/claims` },
          info,
        ),
      );
      throw new WorkflowError(504, "Never delivered");
    }

    await ctx.step(
      "complete",
      async () => {
        await ctx.db
          .update(ordersTable)
          .set({ status: "delivered" })
          .where(eq(ordersTable.id, input.order_id));
        await ctx.emit("order.completed", { order_id: input.order_id });
      },
      { transactional: true },
    );
  }
}
