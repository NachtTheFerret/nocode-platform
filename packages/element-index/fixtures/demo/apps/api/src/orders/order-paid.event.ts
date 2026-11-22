import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPaidEvent = defineEvent(
  "order.paid",
  z.object({
    order_id: z.uuid(),
    payment_id: z.string(),
    items: z.array(z.object({ product_id: z.uuid(), quantity: z.int().positive() })),
  }),
  { description: "Commande payée, à préparer" },
);
