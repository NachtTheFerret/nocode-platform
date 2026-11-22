import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const userSignedUpEvent = defineEvent(
  "user.signed_up",
  z.object({ user_id: z.uuid(), email: z.email() }),
  { description: "Un compte vient d’être créé" },
);
