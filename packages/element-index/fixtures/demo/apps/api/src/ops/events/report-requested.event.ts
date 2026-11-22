import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const reportRequestedEvent = defineEvent(
  "report.requested",
  z.object({ day: z.iso.date() }),
  { description: "Demande du rapport de la nuit" },
);
