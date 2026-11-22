import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const reviewDecidedEvent = defineEvent(
  "review.decided",
  z.object({ order_id: z.uuid(), approved: z.boolean(), reviewer: z.string() }),
  { description: "Décision de la vérification d’un paiement" },
);
