import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const userActivatedEvent = defineEvent("user.activated", z.object({ user_id: z.uuid() }), {
  description: "Le compte a été activé",
});
