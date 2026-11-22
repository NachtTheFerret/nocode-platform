import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const paymentFailedEvent = defineEvent(
  "payment.failed",
  z.object({ subscription_id: z.uuid(), attempt: z.int().min(0) }),
  { description: "Un prélèvement a échoué" },
);
