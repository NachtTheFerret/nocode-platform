import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPlacedEvent = defineEvent(
  "order.placed",
  z.object({ order_id: z.uuid(), total_cents: z.int().positive() }),
  { description: "Commande enregistrée, en attente de paiement" },
);
