import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const legacySyncRequestedEvent = defineEvent(
  "legacy.sync_requested",
  z.object({ since: z.iso.datetime() }),
  { description: "Synchronisation avec l’ancien système" },
);
