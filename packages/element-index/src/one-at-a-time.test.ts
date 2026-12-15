import { describe, expect, it } from "vitest";

import { indexProject, turnFields } from "./index";
import type { IndexedWorkflow } from "./types";

// What two requests get wrong together (ADR 0031, K19): a workflow reads a table, decides, then
// writes it. And the setting that has its runs go one at a time.

const PATH = "apps/api/src/rentals/workflows/book.workflow.ts";

const TABLES = `import { integer, snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const equipmentTable = snakeCase.table("equipment", {
  id: uuid().primaryKey(),
  quantity: integer().notNull(),
  status: text().notNull(),
});

export const bookingsTable = snakeCase.table("bookings", {
  id: uuid().primaryKey().defaultRandom(),
  equipment_id: uuid().notNull(),
  quantity: integer().notNull(),
});

export const clientsTable = snakeCase.table("clients", {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull().unique(),
  name: text().notNull(),
});
`;

/** The steps the workflows below call, as the editor writes them. */
const STEPS = `
  @Step()
  async equipment(id: string) {
    const [equipmentRow] = await this.db.select().from(equipmentTable).where(eq(equipmentTable.id, id)).limit(1);
    if (!equipmentRow) {
      throw new WorkflowError(404, "Matériel inconnu");
    }
    return equipmentRow;
  }

  @Step()
  async booked(id: string) {
    const [bookedRow] = await this.db.select({ total: sum(bookingsTable.quantity).mapWith(Number) }).from(bookingsTable).where(eq(bookingsTable.equipment_id, id));
    return bookedRow?.total ?? 0;
  }

  @Step()
  async client(email: string) {
    const [clientRow] = await this.db.select().from(clientsTable).where(eq(clientsTable.email, email)).limit(1);
    return clientRow ?? null;
  }

  @Step()
  async named(name: string) {
    const [namedRow] = await this.db.select().from(clientsTable).where(eq(clientsTable.name, name)).limit(1);
    return namedRow ?? null;
  }

  @Step({ transactional: true })
  async book(id: string, quantity: number) {
    await this.db.insert(bookingsTable).values({ equipment_id: id, quantity });
  }

  @Step({ transactional: true })
  async register(email: string, name: string) {
    await this.db.insert(clientsTable).values({ email, name });
  }

  @Step({ transactional: true })
  async rent(id: string) {
    await this.db.update(equipmentTable).set({ status: "rented" }).where(eq(equipmentTable.id, id));
  }

  @Step({ transactional: true })
  async rentFree(id: string) {
    const [rentFreeRow] = await this.db.update(equipmentTable).set({ status: "rented" }).where(and(eq(equipmentTable.id, id), eq(equipmentTable.status, "free"))).returning();
    if (!rentFreeRow) {
      throw new WorkflowError(409, "Déjà loué");
    }
  }

  @Step({ attempts: 3 })
  async pay(quantity: number) {
    return httpRequest({ method: "POST", url: "https://payments.example/charges", body: { quantity } });
  }

  @Step()
  async left(quantity: number, total: number) {
    return quantity - total;
  }

  @Step({ transactional: true })
  async bookAtOnce(id: string, quantity: number) {
    const rows = await this.db.select().from(bookingsTable).where(eq(bookingsTable.equipment_id, id));
    if (rows.length >= 3) {
      throw new WorkflowError(409, "Complet");
    }
    await this.db.insert(bookingsTable).values({ equipment_id: id, quantity });
  }

  @Step()
  async checkFree(id: string) {
    const rows = await this.db.select().from(bookingsTable).where(eq(bookingsTable.equipment_id, id));
    if (rows.length > 0) {
      throw new WorkflowError(409, "Déjà réservé");
    }
  }
`;

const workflow = (
  run: string,
  {
    settings = "",
    trigger = '{ type: "http" }',
    input = "z.object({ id: z.uuid(), email: z.email(), quantity: z.int(), order: z.object({ id: z.uuid() }), tags: z.array(z.string()) })",
  } = {},
) => `import { Inject } from "@nestjs/common";
import { bookingsTable, clientsTable, type Db, equipmentTable } from "@repo/db";
import { Step, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { and, eq, sum } from "drizzle-orm";
import { z } from "zod";

import { Workflow } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

@Workflow({
  slug: "book",
  trigger: ${trigger},
  input: ${input},
  ${settings}
})
export class BookWorkflow {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
${run}
  }
${STEPS}
}
`;

/** What the index says of the turns of the workflow, its place aside. */
function saidOf(run: string, options?: Parameters<typeof workflow>[1], path = PATH) {
  const { problems } = indexProject([
    { path: "packages/db/src/tables/rentals.table.ts", text: TABLES },
    { path, text: workflow(run, options) },
  ]);
  return problems
    .filter(({ code }) => code === "read-then-write" || code.startsWith("one-at-a-time"))
    .map(({ code, message }) => ({ code, message }));
}

const codesOf = (...args: Parameters<typeof saidOf>) => saidOf(...args).map(({ code }) => code);

/** K19 of the third gardening test, as it was built from the steps the editor offers. */
const BOOKING = `
    const equipment = await this.equipment(input.id);
    const booked = await this.booked(input.id);
    if (booked + input.quantity > equipment.quantity) {
      throw new WorkflowError(409, "Plus assez de matériel");
    }
    await this.book(input.id, input.quantity);`;

describe("a workflow that reads a table, decides, then writes it", () => {
  it("is warned about, with the setting that mends it (K19)", () => {
    expect(saidOf(BOOKING)).toEqual([
      {
        code: "read-then-write",
        message:
          "book lit bookings, décide, puis y ajoute une ligne : deux demandes en même temps lisent la même chose, et le font toutes les deux. Dans ses réglages, choisissez « Un seul à la fois ».",
      },
    ]);
    // The place is the query that writes.
    const text = workflow(BOOKING);
    const { problems } = indexProject([{ path: PATH, text }]);
    const at = problems.find(({ code }) => code === "read-then-write")?.at;
    expect(text.slice(at?.from, at?.to)).toContain(".insert(bookingsTable)");
  });

  it("is not, once its runs go one at a time, or its code says so its own way", () => {
    for (const settings of ['oneAtATime: "id",', "oneAtATime: true,", "oneAtATime: BY,"]) {
      expect(codesOf(BOOKING, { settings }), settings).toEqual([]);
    }
    expect(codesOf(BOOKING, { settings: "oneAtATime: false," })).toEqual(["read-then-write"]);
  });

  it("is, whatever way its decision is written", () => {
    for (const run of [
      // The write in the branch, and a value worked out before the condition.
      `const booked = await this.booked(input.id);
       const free = booked < 3;
       if (free) { await this.book(input.id, 1); }`,
      // By a step of code.
      `const booked = await this.booked(input.id);
       const left = await this.left(3, booked);
       if (left === 0) { throw new WorkflowError(409, "Complet"); }
       await this.book(input.id, 1);`,
      // The call in the condition.
      `if ((await this.booked(input.id)) >= 3) return { booked: false };
       await this.book(input.id, 1);`,
      // Decided by the step that reads, or all in one step: a transaction changes nothing to it.
      `await this.checkFree(input.id);
       await this.book(input.id, 1);`,
      "await this.bookAtOnce(input.id, 1);",
      // A status looked at, then changed.
      `const equipment = await this.equipment(input.id);
       if (equipment.status !== "free") { throw new WorkflowError(409, "Déjà loué"); }
       await this.rent(input.id);`,
    ]) {
      expect(codesOf(run), run).toEqual(["read-then-write"]);
    }
  });

  it("is not, where two requests do no harm together", () => {
    for (const run of [
      // Read it, 404 without it, change it: what is there stays there.
      `const equipment = await this.equipment(input.id);
       await this.rent(equipment.id);`,
      `const client = await this.client(input.email);
       if (client === null) { throw new WorkflowError(404, "Client inconnu"); }
       await this.register(client.name, "copie");`,
      // Decided on another table.
      `const equipment = await this.equipment(input.id);
       if (equipment.status !== "free") { throw new WorkflowError(409, "Déjà loué"); }
       await this.book(input.id, 1);`,
      // The update looks at the status again.
      `const equipment = await this.equipment(input.id);
       if (equipment.status !== "free") { throw new WorkflowError(409, "Déjà loué"); }
       await this.rentFree(input.id);`,
      // A condition that does not decide the write.
      `const booked = await this.booked(input.id);
       if (booked > 10) { await this.pay(1); }
       await this.book(input.id, 1);`,
      // What a service answers is not what the table holds.
      `const equipment = await this.equipment(input.id);
       const paid = await this.pay(equipment.quantity);
       if (paid.status !== 201) { throw new WorkflowError(402, "Refusé"); }
       await this.rent(input.id);`,
    ]) {
      expect(codesOf(run), run).toEqual([]);
    }
  });

  it("is not when no two rows share the column it looks for a row by; is told so otherwise", () => {
    const register = (read: string) => `
      const client = await this.${read};
      if (client) { throw new WorkflowError(409, "Déjà client"); }
      await this.register(input.email, "Ada");`;

    expect(saidOf(register("client(input.email)"))).toEqual([]);
    expect(saidOf(register('named("Ada")'))[0]?.message).toMatch(
      /choisissez « Un seul à la fois », ou rendez name unique dans la table\.$/,
    );
  });

  it("is not when an event starts it, nor in the old code kept for its runs", () => {
    expect(codesOf(BOOKING, { trigger: '{ type: "event", event: "rental.asked" }' })).toEqual([]);
    expect(codesOf(BOOKING, {}, PATH.replace(".workflow.ts", ".v1.workflow.ts"))).toEqual([]);
  });
});

describe("a workflow whose runs go one at a time", () => {
  it("is warned about when it goes by what is no field of its input", () => {
    const by = (oneAtATime: string, options = {}) =>
      codesOf(BOOKING, { settings: `oneAtATime: "${oneAtATime}",`, ...options });

    expect(by("id")).toEqual([]);
    expect(by("order.id")).toEqual([]);
    expect(saidOf(BOOKING, { settings: 'oneAtATime: "equipmentId",' })).toEqual([
      {
        code: "one-at-a-time-unknown-field",
        message:
          "book fait passer ses runs un par un par equipmentId, qui n'est pas un champ de son entrée : tous attendent les uns derrière les autres. Choisissez un champ dans ses réglages.",
      },
    ]);
    // An input the reader does not read says nothing.
    expect(by("equipmentId", { input: "bookingInput" })).toEqual([]);
  });

  it("can go by each field of its input that holds one value", () => {
    const { elements } = indexProject([{ path: PATH, text: workflow(BOOKING) }]);
    const found = elements.find(
      (element): element is IndexedWorkflow => element.kind === "workflow",
    );

    expect(turnFields(found?.input)).toEqual(["id", "email", "quantity", "order.id"]);
    expect(turnFields(undefined)).toEqual([]);
  });
});
