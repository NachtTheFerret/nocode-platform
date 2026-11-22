import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderReviewRequestedEvent = defineEvent(
  "order.review_requested",
  z.object({ order_id: z.uuid(), payment_id: z.string(), score: z.int().min(0).max(100) }),
  { description: "Paiement à risque : une personne doit le vérifier" },
);
