import { Step } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import type { z } from "zod";

import { reportRequestedEvent } from "#src/ops/events/report-requested.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof reportRequestedEvent.schema>;

// À corriger, pour la démonstration de la liste des problèmes : le slug vient d'une constante, que
// l'outil ne lit pas, et le décorateur annonce une émission que le code ne fait pas.
const SLUG = "promote-products";

@Workflow({
  slug: SLUG,
  name: "Mettre des produits en avant",
  version: 1,
  trigger: { type: "event", event: reportRequestedEvent.name },
  input: reportRequestedEvent.schema,
  emits: ["promotion.published"],
})
export class PromoteProductsWorkflow implements WorkflowRun<Input> {
  async run(input: Input) {
    await this.publish(input.day);
  }

  @Step()
  async publish(day: string) {
    return httpRequest({
      method: "POST",
      url: "https://shop.example/promotions",
      body: { day },
    });
  }
}
