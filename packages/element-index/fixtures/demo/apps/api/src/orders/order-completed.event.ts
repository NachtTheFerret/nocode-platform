import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderCompletedEvent = defineEvent(
  "order.completed",
  z.object({ order_id: z.uuid() }),
  { description: "Commande livrée et close" },
);
