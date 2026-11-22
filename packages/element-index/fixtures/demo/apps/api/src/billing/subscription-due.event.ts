import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const subscriptionDueEvent = defineEvent(
  "subscription.due",
  z.object({ subscription_id: z.uuid() }),
  { description: "Un abonnement arrive à échéance" },
);
