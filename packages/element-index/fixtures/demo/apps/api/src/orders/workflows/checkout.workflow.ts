import { Inject } from "@nestjs/common";
import { type Db, orderItemsTable, ordersTable, productsTable } from "@repo/db";
import { emit, rollback, Step, WorkflowError } from "@repo/workflow";
import { httpRequest, type HttpResponse } from "@repo/workflow/runtime";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { orderCancelledEvent } from "#src/orders/events/order-cancelled.event";
import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { orderPlacedEvent } from "#src/orders/events/order-placed.event";
import { orderReviewRequestedEvent } from "#src/orders/events/order-review-requested.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

export const checkoutInput = z.object({
  customer_email: z.email(),
  card_token: z.string().min(1),
  items: z
    .array(z.object({ product_id: z.uuid(), quantity: z.int().min(1).max(20) }))
    .min(1)
    .max(50),
});
type CheckoutInput = z.output<typeof checkoutInput>;
type Item = CheckoutInput["items"][number];
/** A line of the order, at the price of the catalogue. */
interface Line {
  product_id: string;
  quantity: number;
  unit_price_cents: number;
}
type Order = typeof ordersTable.$inferSelect;

interface Payment {
  id: string;
  declined: boolean;
  score: number;
}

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
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: CheckoutInput) {
    // The prices of the catalogue, read once: a replay reads the same ones.
    const products = await this.products(input.items);
    if (products.length !== new Set(input.items.map((item) => item.product_id)).size) {
      throw new WorkflowError(404, "Unknown product");
    }
    const lines = input.items.map((item) => ({
      ...item,
      unit_price_cents:
        products.find((product) => product.id === item.product_id)?.price_cents ?? 0,
    }));
    const total = lines.reduce((sum, line) => sum + line.unit_price_cents * line.quantity, 0);

    const order = await this.reserve(input.customer_email, lines, total);

    // A failure of the charge or of its score refunds the charge.
    let payment: Payment;
    try {
      const charge = await this.charge(order, { token: input.card_token });
      const risk = await this.risk(String(charge.body.id));
      payment = {
        id: String(charge.body.id),
        declined: charge.status === 402,
        score: Number(risk.body.score),
      };
    } catch {
      // The charge is refunded, the stock given back by the cancel workflow.
      await rollback();
      await this.release(order.id);
      throw new WorkflowError(502, "Payment service failed");
    }

    if (payment.declined) {
      throw new WorkflowError(402, "Card declined");
    } else if (payment.score >= RISK_REVIEW) {
      await this.hold(order.id, payment);
      return { order_id: order.id, status: "review" };
    }

    await this.confirm(order.id, payment.id, input.items);
    return { order_id: order.id, status: "paid" };
  }

  @Step()
  async products(items: Item[]) {
    return this.db
      .select()
      .from(productsTable)
      .where(
        inArray(
          productsTable.id,
          items.map((item) => item.product_id),
        ),
      );
  }

  /** The stock, the order and its lines, written together with the emission. */
  @Step({ transactional: true })
  async reserve(email: string, lines: Line[], total: number) {
    for (const line of lines) {
      const reserved = await this.db
        .update(productsTable)
        .set({ stock: sql`${productsTable.stock} - ${line.quantity}` })
        .where(and(eq(productsTable.id, line.product_id), gte(productsTable.stock, line.quantity)))
        .returning({ id: productsTable.id });
      if (reserved.length === 0) throw new WorkflowError(409, "Not enough stock");
    }
    const [created] = await this.db
      .insert(ordersTable)
      .values({ customer_email: email, total_cents: total })
      .returning();
    if (!created) throw new Error("orders: the row was not written");
    await this.db
      .insert(orderItemsTable)
      .values(lines.map((line) => ({ order_id: created.id, ...line })));
    await emit(orderPlacedEvent, { order_id: created.id, total_cents: total });
    return created;
  }

  /** The card goes under its key `token`: the journal masks it, here and in the refund. */
  @Step({ attempts: 3, backoff: "2s", undo: "refund" })
  async charge(order: Order, card: { token: string }) {
    return httpRequest({
      method: "POST",
      url: "https://payments.example/charges",
      body: { amount: order.total_cents, token: card.token, order: order.id },
    });
  }

  @Step({ attempts: 5 })
  async refund(charged: HttpResponse) {
    return httpRequest({
      method: "POST",
      url: `https://payments.example/charges/${charged.body.id}/refunds`,
    });
  }

  @Step()
  async risk(chargeId: string) {
    return httpRequest({ method: "GET", url: `https://risk.example/scores/${chargeId}` });
  }

  @Step({ transactional: true })
  async release(orderId: string) {
    await this.db
      .update(ordersTable)
      .set({ status: "cancelled" })
      .where(eq(ordersTable.id, orderId));
    await emit(orderCancelledEvent, { order_id: orderId, reason: "stock" });
  }

  @Step({ transactional: true })
  async hold(orderId: string, payment: Payment) {
    await this.db.update(ordersTable).set({ status: "review" }).where(eq(ordersTable.id, orderId));
    await emit(orderReviewRequestedEvent, {
      order_id: orderId,
      payment_id: payment.id,
      score: payment.score,
    });
  }

  @Step({ transactional: true })
  async confirm(orderId: string, paymentId: string, items: Item[]) {
    await this.db
      .update(ordersTable)
      .set({ status: "paid", payment_id: paymentId })
      .where(eq(ordersTable.id, orderId));
    await emit(orderPaidEvent, { order_id: orderId, payment_id: paymentId, items });
  }
}
