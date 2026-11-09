// Copied into the project of check-project, as the user writes a custom block by hand.
import { z } from "zod";

import { defineBlock } from "#src/generated/runtime";

export default defineBlock({
  name: "Envoyer une facture",
  input: z.object({ order_id: z.uuid(), email: z.email() }),
  output: z.object({ invoice_url: z.url() }),
  async run(ctx, input) {
    if (!ctx.db) {
      throw new Error("A block works with the database");
    }
    return { invoice_url: `https://invoices.example/${input.order_id}/${ctx.attempt}` };
  },
});
