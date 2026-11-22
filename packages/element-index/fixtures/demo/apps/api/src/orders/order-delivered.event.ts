import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderDeliveredEvent = defineEvent(
  "order.delivered",
  z.object({ order_id: z.uuid(), delivered_at: z.iso.datetime() }),
  { description: "Le transporteur a livré la commande" },
);
