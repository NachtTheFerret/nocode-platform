import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const itemBackorderedEvent = defineEvent(
  "item.backordered",
  z.object({ order_id: z.uuid(), product_id: z.uuid() }),
  { description: "Un article manque en entrepôt" },
);
