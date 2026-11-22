import { orderItemsTable, ordersTable, productsTable } from "@repo/db";
import { type WorkflowContext, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

export const checkoutInput = z.object({
  customer_email: z.email(),
  card_token: z.string().min(1),
  items: z
    .array(z.object({ product_id: z.uuid(), quantity: z.int().min(1).max(20) }))
    .min(1)
    .max(50),
});
type CheckoutInput = z.output<typeof checkoutInput>;

/** The risk score over which a person checks the payment before the order goes on. */
const RISK_REVIEW = 70;

@Workflow({
  slug: "checkout",
  name: "Passer une commande",
  version: 1,
  trigger: { type: "http" },
  route: { method: "POST", path: "/checkout" },
  input: checkoutInput,
  description:
    "Réserve le stock, débite la carte, puis confirme la commande, ou la fait vérifier par une personne quand le paiement est à risque.",
  emits: ["order.placed", "order.cancelled", "order.review_requested", "order.paid"],
})
export class CheckoutWorkflow implements WorkflowRun<CheckoutInput> {
  async run(ctx: WorkflowContext, input: CheckoutInput) {
    // The prices of the catalogue, read once: a replay reads the same ones.
    const products = await ctx.step("products", async () =>
      ctx.db
        .select()
        .from(productsTable)
        .where(
          inArray(
            productsTable.id,
            input.items.map((item) => item.product_id),
          ),
        ),
    );
    if (products.length !== new Set(input.items.map((item) => item.product_id)).size) {
      throw new WorkflowError(404, "Unknown product");
    }
    const priceOf = (id: string) => products.find((product) => product.id === id)?.price_cents ?? 0;
    const total = input.items.reduce(
      (sum, item) => sum + priceOf(item.product_id) * item.quantity,
      0,
    );

    // The stock, the order and its lines, written together with the emission.
    const order = await ctx.step(
      "reserve",
      async () => {
        for (const item of input.items) {
          const reserved = await ctx.db
            .update(productsTable)
            .set({ stock: sql`${productsTable.stock} - ${item.quantity}` })
            .where(
              and(eq(productsTable.id, item.product_id), gte(productsTable.stock, item.quantity)),
            )
            .returning({ id: productsTable.id });
          if (reserved.length === 0) throw new WorkflowError(409, "Not enough stock");
        }
        const [created] = await ctx.db
          .insert(ordersTable)
          .values({ customer_email: input.customer_email, total_cents: total })
          .returning();
        if (!created) throw new Error("orders: the row was not written");
        await ctx.db.insert(orderItemsTable).values(
          input.items.map((item) => ({
            order_id: created.id,
            product_id: item.product_id,
            quantity: item.quantity,
            unit_price_cents: priceOf(item.product_id),
          })),
        );
        await ctx.emit("order.placed", { order_id: created.id, total_cents: total });
        return created;
      },
      { transactional: true },
    );

    const payment = await ctx.try("payment", {
      steps: async (paymentCtx) => {
        const charge = await paymentCtx.step(
          "charge",
          (info) =>
            httpRequest(
              {
                method: "POST",
                url: "https://payments.example/charges",
                body: { amount: total, token: input.card_token, order: order.id },
              },
              info,
            ),
          {
            attempts: 3,
            backoff: "2s",
            undo: async (undoCtx, charged) => {
              await undoCtx.step(
                "refund",
                (info) =>
                  httpRequest(
                    {
                      method: "POST",
                      url: `https://payments.example/charges/${charged.body.id}/refunds`,
                    },
                    info,
                  ),
                { attempts: 5 },
              );
            },
          },
        );
        const risk = await paymentCtx.step("risk", (info) =>
          httpRequest(
            { method: "GET", url: `https://risk.example/scores/${charge.body.id}` },
            info,
          ),
        );
        return {
          id: String(charge.body.id),
          declined: charge.status === 402,
          score: Number(risk.body.score),
        };
      },
      catch: async (catchCtx) => {
        // The charge is refunded, the stock given back by the cancel workflow.
        await catchCtx.rollback({ scope: "block" });
        await catchCtx.step(
          "release",
          async () => {
            await ctx.db
              .update(ordersTable)
              .set({ status: "cancelled" })
              .where(eq(ordersTable.id, order.id));
            await ctx.emit("order.cancelled", { order_id: order.id, reason: "stock" });
          },
          { transactional: true },
        );
        throw new WorkflowError(502, "Payment service failed");
      },
    });

    if (payment.declined) {
      throw new WorkflowError(402, "Card declined");
    } else if (payment.score >= RISK_REVIEW) {
      await ctx.step(
        "hold",
        async () => {
          await ctx.db
            .update(ordersTable)
            .set({ status: "review" })
            .where(eq(ordersTable.id, order.id));
          await ctx.emit("order.review_requested", {
            order_id: order.id,
            payment_id: payment.id,
            score: payment.score,
          });
        },
        { transactional: true },
      );
      return { order_id: order.id, status: "review" };
    }

    await ctx.step(
      "confirm",
      async () => {
        await ctx.db
          .update(ordersTable)
          .set({ status: "paid", payment_id: payment.id })
          .where(eq(ordersTable.id, order.id));
        await ctx.emit("order.paid", {
          order_id: order.id,
          payment_id: payment.id,
          items: input.items,
        });
      },
      { transactional: true },
    );
    return { order_id: order.id, status: "paid" };
  }
}
