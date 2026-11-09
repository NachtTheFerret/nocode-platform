import { orders, products } from "@repo/db";
import { createOrderSchema } from "@repo/schemas";
import { defineEvent, defineWorkflow, WorkflowError } from "@repo/workflow";
import { and, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";

// Written by hand as the generator will write it: `create-order` is its target (conception,
// section 7).

export const orderCreated = defineEvent(
  "order.created",
  z.object({ orderId: z.uuid(), productId: z.uuid(), quantity: z.int() }),
);

/**
 * Runs in the request. It only looks at the stock, to refuse at once what cannot be served: two
 * orders at the same time may both pass, and `fulfill-order` decides between them.
 */
export const createOrderWorkflow = defineWorkflow({
  slug: "create-order",
  trigger: { type: "http" },
  input: createOrderSchema,
  run: async (ctx, input) => {
    const product = await ctx.step("product", async () => {
      const [row] = await ctx.db.select().from(products).where(eq(products.id, input.productId));
      if (!row) {
        throw new WorkflowError(404, "Unknown product");
      }
      return row;
    });
    if (product.stock < input.quantity) {
      throw new WorkflowError(409, "Not enough stock");
    }
    // In one transaction: an order without its event would never be fulfilled.
    return ctx.step(
      "order",
      async () => {
        const [order] = await ctx.db.insert(orders).values(input).returning();
        if (!order) {
          throw new Error("The order was not created");
        }
        await ctx.emit(orderCreated.name, {
          orderId: order.id,
          productId: order.productId,
          quantity: order.quantity,
        });
        return order;
      },
      { transactional: true },
    );
  },
});

/** Durable: it takes the stock once, even if its worker dies. */
export const fulfillOrderWorkflow = defineWorkflow({
  slug: "fulfill-order",
  trigger: { type: "event", event: orderCreated.name },
  input: orderCreated.schema,
  run: (ctx, { orderId, productId, quantity }) =>
    ctx.step(
      "reserve-stock",
      async () => {
        // The condition is in the statement: of two orders for the last unit, one gets it.
        const reserved = await ctx.db
          .update(products)
          .set({ stock: sql`${products.stock} - ${quantity}` })
          .where(and(eq(products.id, productId), gte(products.stock, quantity)))
          .returning({ id: products.id });
        const status = reserved.length > 0 ? "confirmed" : "rejected";
        await ctx.db.update(orders).set({ status }).where(eq(orders.id, orderId));
        return status;
      },
      { transactional: true },
    ),
});
