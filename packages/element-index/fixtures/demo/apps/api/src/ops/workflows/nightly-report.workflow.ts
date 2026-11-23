import { Inject } from "@nestjs/common";
import { type Db, ordersTable, subscriptionsTable } from "@repo/db";
import { Step } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { and, gte, lt } from "drizzle-orm";
import type { z } from "zod";

import { reportRequestedEvent } from "#src/ops/events/report-requested.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

type Input = z.output<typeof reportRequestedEvent.schema>;

@Workflow({
  slug: "nightly-report",
  name: "Rapport de la nuit",
  version: 1,
  trigger: { type: "event", event: reportRequestedEvent.name },
  input: reportRequestedEvent.schema,
  description:
    "Les commandes et les abonnements de la veille, par statut, envoyés sur le canal de l'équipe.",
})
export class NightlyReportWorkflow implements WorkflowRun<Input> {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    const from = new Date(`${input.day}T00:00:00Z`);
    const to = new Date(from.getTime() + 24 * 3600 * 1000);
    const orders = await this.orders(from, to);
    const renewals = await this.renewals(from, to);

    // The figures, from what the steps read: plain TypeScript, an opaque block for the tool.
    const byStatus = new Map<string, number>();
    for (const order of orders) {
      byStatus.set(order.status, (byStatus.get(order.status) ?? 0) + 1);
    }
    const revenue = orders
      .filter((order) => order.status !== "cancelled" && order.status !== "refunded")
      .reduce((sum, order) => sum + order.total_cents, 0);
    const lines = [...byStatus].map(([status, count]) => `${status} : ${count}`);

    if (orders.length === 0 && renewals.length === 0) {
      return { sent: false };
    }
    await this.post([`Rapport du ${input.day}`, ...lines, `CA : ${revenue / 100} €`].join("\n"));
    return { sent: true };
  }

  @Step()
  async orders(from: Date, to: Date) {
    return this.db
      .select()
      .from(ordersTable)
      .where(and(gte(ordersTable.created_at, from), lt(ordersTable.created_at, to)));
  }

  @Step()
  async renewals(from: Date, to: Date) {
    return this.db
      .select()
      .from(subscriptionsTable)
      .where(and(gte(subscriptionsTable.renews_at, from), lt(subscriptionsTable.renews_at, to)));
  }

  @Step({ attempts: 3 })
  async post(text: string) {
    return httpRequest({
      method: "POST",
      url: "https://chat.example/hooks/team",
      body: { text },
    });
  }
}
