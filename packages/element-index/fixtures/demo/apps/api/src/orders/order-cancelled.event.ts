import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderCancelledEvent = defineEvent(
  "order.cancelled",
  z.object({ order_id: z.uuid(), reason: z.enum(["customer", "fraud", "stock", "review"]) }),
  { description: "Commande annulée" },
);
