import type { EventDefinition, WorkflowDefinition } from "@repo/workflow";

import { fulfillOrderWorkflow, orderCreated } from "#src/orders/orders.workflows";

// What the engine of this API knows. A workflow run in a request needs no entry here, unless
// another one is triggered by what it emits: then its events do.

export const workflows: readonly WorkflowDefinition[] = [fulfillOrderWorkflow];

export const events: readonly EventDefinition[] = [orderCreated];
