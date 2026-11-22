import { defineWorkflow } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { z } from "zod";

/**
 * Written with defineWorkflow, as the engine allows it: the tool reads it, but no module of the
 * application registers it, so the application never runs it (the editor says so).
 */
export const legacySync = defineWorkflow({
  slug: "legacy-sync",
  name: "Synchroniser l'ancien système",
  version: 1,
  trigger: { type: "event", event: "legacy.sync_requested" },
  input: z.object({ since: z.iso.datetime() }),
  async run(ctx, input) {
    const page = await ctx.step("export", (info) =>
      httpRequest(
        { method: "GET", url: `https://legacy.example/orders?since=${input.since}` },
        info,
      ),
    );
    await ctx.step(
      "import",
      async () => ({ rows: Array.isArray(page.body) ? page.body.length : 0 }),
      {
        transactional: true,
      },
    );
  },
});
