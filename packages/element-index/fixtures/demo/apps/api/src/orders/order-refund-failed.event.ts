import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderRefundFailedEvent = defineEvent(
  "order.refund_failed",
  z.object({ order_id: z.uuid() }),
  { description: "Le remboursement n’est pas passé" },
);
