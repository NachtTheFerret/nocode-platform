import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow, readFile } from "./index";
import { demoFiles } from "./test-corpus";
import type { IndexedWorkflow } from "./types";

// The settings of a workflow written in its code (V2-workflow-reglages): its name, its
// documentation, whether a run that fails undoes, the event that starts it.

const FULFILL = "apps/api/src/orders/workflows/fulfill-order.workflow.ts";
const CHECKOUT = "apps/api/src/orders/workflows/checkout.workflow.ts";
const LEGACY = "apps/api/src/ops/workflows/legacy-sync.workflow.ts";
const PAY = "apps/api/src/orders/workflows/pay-order.workflow.ts";
const textOf = (path: string) => demoFiles().find((file) => file.path === path)?.text ?? "";

const workflowsOf = (path: string, text: string) =>
  readFile(path, text).elements.filter((element) => element.kind === "workflow");
const workflowOf = (path: string, text: string) => workflowsOf(path, text)[0] as IndexedWorkflow;

/** The text once the edit is made, or why it was refused. */
const apply = (path: string, edit: Edit, text = textOf(path)) => {
  const result = editWorkflow(path, text, edit);
  return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
};

const PAID_IMPORT = 'import { orderPaidEvent } from "#src/orders/events/order-paid.event";';
const SHIPPED = { local: "orderShippedEvent", from: "#src/orders/events/order-shipped.event" };
const SHIPPED_IMPORT =
  'import { orderShippedEvent } from "#src/orders/events/order-shipped.event";';
const toShipped = { kind: "workflow-event", workflow: 0, event: SHIPPED } as const;

/** A workflow of PAY, `@Workflow({ … })` with these settings, after these imports. */
const payOrder = (settings: string, imports = PAID_IMPORT) => `import type { z } from "zod";

${imports}

type Input = z.output<typeof orderPaidEvent.schema>;

@Workflow({
${settings}
})
export class PayOrderWorkflow {
  async run(input: Input) {}
}
`;

/** The settings of a workflow of PAY that order.paid starts. */
const PAID_SETTINGS = `  slug: "pay-order",
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,`;

describe("the settings of a workflow", () => {
  it("reads a description written on several lines, its escapes read, and settings in code", () => {
    const text = textOf(FULFILL)
      .replace(/description:\s*"[^"]*",/, "description: `# Préparer\n\nUn \\`run\\` et \\${x}.`,")
      .replace('name: "Préparer et expédier une commande"', "name: NAME");
    const workflow = workflowOf(FULFILL, text);
    expect(workflow.description).toBe("# Préparer\n\nUn `run` et ${x}.");
    expect(workflow.rollbackOnFailure).toBe(false);
    expect(workflow.asCode).toEqual({ name: "NAME" });
    expect(workflow.form).toBe("decorator");
    // An escape the reader does not read: the description is code.
    const unicode = text.replace("# Préparer", "\\u0041");
    expect(workflowOf(FULFILL, unicode).description).toBeUndefined();
    expect(workflowOf(FULFILL, unicode).asCode?.description).toContain("\\u0041");
  });

  it("reads each escape of a template or a string as JavaScript does, or says it is code", () => {
    const described = (description: string) =>
      workflowOf(
        FULFILL,
        textOf(FULFILL).replace(/description:\s*"[^"]*",/, `description: ${description},`),
      );
    expect(described("`a\\tb\\nc\\\\d\\r\\\"\\'`").description).toBe("a\tb\nc\\d\r\"'");
    expect(described("'it\\'s'").description).toBe("it's");
    expect(described('"a\\u0041\\n\\/"').description).toBe("aA\n/");
    // A tab typed as it is in a string: JavaScript takes it, JSON does not.
    expect(described('"a\tb\\n"').description).toBe("a\tb\n");
    // What JSON does not read, or reads otherwise: the description is code, kept as written.
    for (const code of [
      '"Payer \\x41"',
      '"Don\\\'t"',
      "'say \\\"hi\\\"'",
      '"a\\0"',
      '"a\\v"',
      '"a\\u{1F600}"',
      '"a\\\nb"',
      "`a\\\nb`",
      "`a\\x41`",
    ]) {
      expect(described(code).description, code).toBeUndefined();
      expect(described(code).asCode?.description, code).toBe(code);
    }
    // Its name too: a template's escapes read, an escape JSON does not read in code.
    const named = (name: string) =>
      workflowOf(
        FULFILL,
        textOf(FULFILL).replace('name: "Préparer et expédier une commande"', `name: ${name}`),
      );
    expect(named("`Say \\`hi\\``").name).toBe("Say `hi`");
    expect(named('"Pa\\x79er"').name).toBeUndefined();
    expect(named('"Pa\\x79er"').asCode?.name).toBe('"Pa\\x79er"');
    // A line end typed in a template, CRLF or CR alone, is read as JavaScript reads it: `\n`.
    expect(described("`a\r\nb\rc`").description).toBe("a\nb\nc");
    // An escaped `\r` stays a CR; a line continued by a CRLF is still code.
    expect(described("`a\\rb`").description).toBe("a\rb");
    expect(described("`a\\\r\nb`").description).toBeUndefined();
  });

  it("says a setting written as a shorthand, or that a spread or a computed key may give, is code", () => {
    const shorthand = `const name = "Payer";
const description = "x";
const rollbackOnFailure = false;

@Workflow({ slug: "pay-order", name, trigger: { type: "manual" }, description, rollbackOnFailure })
export class PayOrder {
  async run() {}
}
`;
    expect(workflowOf(PAY, shorthand).asCode).toEqual({
      name: "name",
      description: "description",
      rollbackOnFailure: "rollbackOnFailure",
    });
    expect(workflowOf(PAY, shorthand).rollbackOnFailure).toBeUndefined();
    // Whole properties, which no typed value replaces.
    expect(workflowOf(PAY, shorthand).inCodeOnly).toEqual([
      "name",
      "description",
      "rollbackOnFailure",
    ]);
    const file = (settings: string) =>
      `const defaults = { rollbackOnFailure: false } as const;\n\n@Workflow({ ${settings} })\nexport class PayOrder {\n  async run() {}\n}\n`;
    const spread = (settings: string) => workflowOf(PAY, file(settings));
    // What the spread may give, unless the code says it after.
    const before = spread(
      'slug: "pay-order", ...defaults, name: "Payer", rollbackOnFailure: false',
    );
    expect(before.name).toBe("Payer");
    expect(before.rollbackOnFailure).toBe(false);
    expect(before.asCode).toEqual({ description: "...defaults", oneAtATime: "...defaults" });
    expect(before.inCodeOnly).toEqual(["description", "oneAtATime"]);
    const after = spread('slug: "pay-order", rollbackOnFailure: false, ...defaults');
    expect(after.rollbackOnFailure).toBeUndefined();
    expect(after.asCode).toEqual({
      name: "...defaults",
      description: "...defaults",
      rollbackOnFailure: "...defaults",
      oneAtATime: "...defaults",
    });
    const computed = spread('slug: "pay-order", name: "Payer", [key]: false');
    expect(computed.name).toBeUndefined();
    expect(computed.asCode?.name).toBe("[key]: false");
    expect(computed.inCodeOnly).toContain("name");
    // Nor over what a computed key written after them may give.
    for (const edit of [
      { kind: "workflow-name", workflow: 0, name: "Autre" },
      { kind: "workflow-description", workflow: 0, description: "Doc" },
      { kind: "workflow-rollback", workflow: 0, rollbackOnFailure: true },
    ] as const) {
      expect(
        apply(
          PAY,
          edit,
          file(
            'slug: "pay-order", name: "Payer", description: "x", rollbackOnFailure: false, [key]: 1',
          ),
        ),
        edit.kind,
      ).toEqual({ refused: "Ce réglage est écrit en code : changez-le dans la vue Code." });
    }
    // A constant after its colon is a value the writer replaces: not code only.
    const constant = spread(
      'slug: "pay-order", name: NAME, description: "x", rollbackOnFailure: false',
    );
    expect(constant.asCode).toEqual({ name: "NAME" });
    expect(constant).not.toHaveProperty("inCodeOnly");
    // The writer does not write over them: the console shows them read only.
    for (const edit of [
      { kind: "workflow-rollback", workflow: 0, rollbackOnFailure: true },
      { kind: "workflow-rollback", workflow: 0, rollbackOnFailure: false },
      { kind: "workflow-description", workflow: 0, description: "Doc" },
      { kind: "workflow-name", workflow: 0, name: "Payer" },
    ] as const) {
      expect(apply(PAY, edit, shorthand), edit.kind).toEqual({
        refused: "Ce réglage est écrit en code : changez-le dans la vue Code.",
      });
    }
    expect(
      apply(
        PAY,
        { kind: "workflow-rollback", workflow: 0, rollbackOnFailure: true },
        `@Workflow({ slug: "pay-order", rollbackOnFailure: false, ...defaults })\nexport class PayOrder {\n  async run() {}\n}\n`,
      ),
    ).toEqual({ refused: "Ce réglage est écrit en code : changez-le dans la vue Code." });
    // Taken off, a setting would come from a spread or a computed key written before it: yes is
    // written, and a documentation cleared is refused.
    const undoes = { kind: "workflow-rollback", workflow: 0, rollbackOnFailure: true } as const;
    for (const before of ["...defaults", "[key]: false"]) {
      const out = apply(
        PAY,
        undoes,
        file(`slug: "pay-order", ${before}, trigger: { type: "manual" }, rollbackOnFailure: false`),
      ) as string;
      expect(out, before).toContain(
        `${before}, trigger: { type: "manual" }, rollbackOnFailure: true`,
      );
      expect(workflowOf(PAY, out).rollbackOnFailure, before).toBe(true);
      expect(workflowOf(PAY, out).asCode?.rollbackOnFailure, before).toBeUndefined();
    }
    const documented = `const defaults = { description: "Défaut" };\n\n@Workflow({ slug: "pay-order", ...defaults, description: "Mine" })\nexport class PayOrder {\n  async run() {}\n}\n`;
    expect(workflowOf(PAY, documented).description).toBe("Mine");
    expect(
      apply(PAY, { kind: "workflow-description", workflow: 0, description: " " }, documented),
    ).toEqual({
      refused:
        "Effacé, ce réglage viendrait de ce que le code écrit avant lui : changez-le dans la vue Code.",
    });
    // Written after the spread, a value replaces it as any.
    expect(
      apply(PAY, { kind: "workflow-description", workflow: 0, description: "Autre" }, documented),
    ).toContain('...defaults, description: "Autre"');
  });

  it("says when its input is the schema of the event that starts it: that event can change", () => {
    const inputOf = (settings: string, imports?: string) =>
      workflowOf(PAY, payOrder(settings, imports)).inputOf;
    expect(inputOf(PAID_SETTINGS)).toBe("event");
    // Named by a string, the event is the one whose schema the input is.
    expect(
      inputOf(
        '  slug: "pay-order",\n  trigger: { type: "event", event: "order.paid" },\n  input: orderPaidEvent.schema,',
      ),
    ).toBe("event");
    for (const settings of [
      // A schema of its own, the schema of another event, none.
      '  slug: "pay-order",\n  trigger: { type: "event", event: "order.paid" },\n  input: z.object({ order_id: z.string() }),',
      '  slug: "pay-order",\n  trigger: { type: "event", event: orderPaidEvent.name },\n  input: orderDeliveredEvent.schema,',
      '  slug: "pay-order",\n  trigger: { type: "event", event: "order.shipped" },',
      // Not started by an event.
      '  slug: "pay-order",\n  trigger: { type: "manual" },\n  input: orderPaidEvent.schema,',
    ]) {
      expect(inputOf(settings), settings).toBeUndefined();
    }
    expect(workflowOf(LEGACY, textOf(LEGACY)).inputOf).toBeUndefined();
    expect(workflowOf(FULFILL, textOf(FULFILL)).inputOf).toBe("event");
    // Named by a string, the event is taken for the one whose schema the input is: the reader
    // does not know the names of the events of other files.
    const delivered = payOrder(
      '  slug: "pay-order",\n  trigger: { type: "event", event: "order.paid" },\n  input: orderDeliveredEvent.schema,',
      'import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";',
    ).replaceAll("orderPaidEvent", "orderDeliveredEvent");
    expect(workflowOf(PAY, delivered).inputOf).toBe("event");
  });

  it("writes in defineWorkflow only what its type takes", () => {
    const legacy = textOf(LEGACY);
    expect(workflowOf(LEGACY, legacy).form).toBe("define");
    expect(apply(LEGACY, { kind: "workflow-name", workflow: 0, name: "Synchro" })).toContain(
      'name: "Synchro",',
    );
    const kept = apply(LEGACY, {
      kind: "workflow-rollback",
      workflow: 0,
      rollbackOnFailure: false,
    });
    expect(workflowOf(LEGACY, kept as string).rollbackOnFailure).toBe(false);
    // The engine's defineWorkflow has no description: tsc would refuse it.
    expect(
      apply(LEGACY, { kind: "workflow-description", workflow: 0, description: "# A\n\nb" }),
    ).toEqual({
      refused:
        "Un workflow écrit avec defineWorkflow ne prend pas de documentation : écrivez-le en classe @Workflow dans la vue Code.",
    });
    // Its input is a schema of its own, not that of its event: it does not follow a new event.
    expect(
      apply(LEGACY, {
        kind: "workflow-event",
        workflow: 0,
        event: { local: "orderPaidEvent", from: "#src/orders/events/order-paid.event" },
      }),
    ).toEqual({
      refused:
        "L'entrée de ce workflow ne vient pas de son événement : changez-la dans la vue Code.",
    });
    // Its settings must be the object it is given: what a call gives is not read.
    expect(
      apply(
        LEGACY,
        { kind: "workflow-name", workflow: 0, name: "Synchro" },
        legacy
          .replace("defineWorkflow({", "defineWorkflow(withDefaults({")
          .replace(/\}\);\n$/, "}));\n"),
      ),
    ).toEqual({
      refused:
        "Les réglages de ce workflow ne sont pas écrits tels quels : modifiez-les dans la vue Code.",
    });
  });

  it("writes whether its runs go one at a time: by a field, all of them, or together (K19)", () => {
    const set = (oneAtATime: boolean | string, text?: string) =>
      apply(FULFILL, { kind: "workflow-one-at-a-time", workflow: 0, oneAtATime }, text) as string;
    expect(workflowOf(FULFILL, textOf(FULFILL)).oneAtATime).toBeUndefined();

    const byOrder = set("order.id");
    expect(byOrder).toContain('oneAtATime: "order.id",');
    expect(workflowOf(FULFILL, byOrder).oneAtATime).toBe("order.id");
    const whole = set(true, byOrder);
    expect(whole).toContain("oneAtATime: true,");
    expect(workflowOf(FULFILL, whole).oneAtATime).toBe(true);
    // Together is what the engine does unless told otherwise: the code says nothing.
    expect(set(false, whole)).not.toContain("oneAtATime");

    // A constant is a value the writer replaces, and the console shows as code.
    const constant = byOrder.replace('"order.id"', "BY");
    expect(workflowOf(FULFILL, constant).oneAtATime).toBeUndefined();
    expect(workflowOf(FULFILL, constant).asCode).toEqual({ oneAtATime: "BY" });
    expect(set("order_id", constant)).toContain('oneAtATime: "order_id",');
    expect(set('a"b')).toEqual({
      refused: "Un run à la fois se règle par le nom d'un champ de l'entrée.",
    });
    // `defineWorkflow` takes it too.
    expect(
      apply(LEGACY, { kind: "workflow-one-at-a-time", workflow: 0, oneAtATime: true }),
    ).toContain("oneAtATime: true,");
  });

  it("writes its name, and refuses an empty one", () => {
    const named = apply(FULFILL, { kind: "workflow-name", workflow: 0, name: " Expédier " });
    expect(named).toContain('name: "Expédier",');
    expect(workflowOf(FULFILL, named as string).name).toBe("Expédier");
    expect(apply(FULFILL, { kind: "workflow-name", workflow: 0, name: "a\nb" })).toEqual({
      refused: "Un workflow a un nom, sur une ligne.",
    });
    expect(apply(FULFILL, { kind: "workflow-name", workflow: 0, name: "   " })).toEqual({
      refused: "Un workflow a un nom, sur une ligne.",
    });
    expect(apply(FULFILL, { kind: "workflow-name", workflow: 3, name: "x" })).toEqual({
      refused: "Ce workflow n'est plus dans le fichier.",
    });
    // A name the code writes after its colon otherwise than as the reader reads it (a constant,
    // a template that reads one, an escape it does not read): the value typed replaces it, as
    // the field says.
    for (const written of ["NAME", "`Pa${NAME}`", '"Pa\\x79er"']) {
      const text = textOf(FULFILL).replace(
        'name: "Préparer et expédier une commande"',
        `name: ${written}`,
      );
      expect(workflowOf(FULFILL, text).asCode?.name, written).toBe(written);
      const out = apply(FULFILL, { kind: "workflow-name", workflow: 0, name: "Payer" }, text);
      expect(out, written).toContain('name: "Payer",');
      expect(workflowOf(FULFILL, out as string).name, written).toBe("Payer");
      expect(workflowOf(FULFILL, out as string).asCode?.name, written).toBeUndefined();
    }
  });

  it("writes its documentation as a string, or a template on several lines, and takes it off empty", () => {
    const markdown = "# Préparer\n\nUn `run` qui coûte ${prix} et \\ fin.\n";
    const written = apply(FULFILL, {
      kind: "workflow-description",
      workflow: 0,
      description: markdown,
    }) as string;
    expect(written).toContain("`# Préparer\n\nUn \\`run\\` qui coûte \\${prix} et \\\\ fin.`,");
    // Read again, it says what was written, its last line end aside.
    expect(workflowOf(FULFILL, written).description).toBe(markdown.trimEnd());
    expect(
      apply(FULFILL, { kind: "workflow-description", workflow: 0, description: "Une ligne." }),
    ).toMatch(/description:\s+"Une ligne\.",/);
    const gone = apply(FULFILL, { kind: "workflow-description", workflow: 0, description: " \n" });
    expect(gone).not.toContain("description:");
    expect(workflowOf(FULFILL, gone as string).description).toBeUndefined();
  });

  it("says nothing when a run that fails undoes, the engine's default, and writes false", () => {
    const undoes = apply(FULFILL, {
      kind: "workflow-rollback",
      workflow: 0,
      rollbackOnFailure: true,
    });
    expect(undoes).not.toContain("rollbackOnFailure");
    expect(workflowOf(FULFILL, undoes as string).rollbackOnFailure).toBeUndefined();
    const back = apply(
      FULFILL,
      { kind: "workflow-rollback", workflow: 0, rollbackOnFailure: false },
      undoes as string,
    );
    expect(workflowOf(FULFILL, back as string).rollbackOnFailure).toBe(false);
  });

  it("starts it with another event: the trigger, its input and its imports follow", () => {
    const delivered = apply(FULFILL, {
      kind: "workflow-event",
      workflow: 0,
      event: { local: "orderDeliveredEvent", from: "#src/orders/events/order-delivered.event" },
    }) as string;
    expect(delivered).toContain('trigger: { type: "event", event: orderDeliveredEvent.name },');
    expect(delivered).toContain("input: orderDeliveredEvent.schema,");
    expect(delivered).toContain("type Input = z.output<typeof orderDeliveredEvent.schema>;");
    // Nothing reads the old event any more: its import goes.
    expect(delivered).not.toContain("orderPaidEvent");
    expect(workflowOf(FULFILL, delivered).trigger).toEqual({
      type: "event",
      reference: { local: "orderDeliveredEvent", from: "#src/orders/events/order-delivered.event" },
    });
    // A new event is imported.
    const shipped = apply(FULFILL, toShipped) as string;
    expect(shipped).toContain(SHIPPED_IMPORT);
    expect(apply(CHECKOUT, toShipped)).toEqual({
      refused: "Ce workflow n'est pas lancé par un événement.",
    });
  });

  it("puts the new event's import in place of the old one's, alone on its line", () => {
    // Taken out and put in at the same line, the two imports overlapped: the edit was refused.
    const text = `import type { z } from "zod";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";

type Input = z.output<typeof orderPaidEvent.schema>;

@Workflow({
  slug: "pay-order",
  name: "Payer",
  version: 1,
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
})
export class PayOrderWorkflow {
  async run(input: Input) {}
}
`;
    expect(apply(PAY, toShipped, text)).toBe(
      text.replace(PAID_IMPORT, SHIPPED_IMPORT).replaceAll("orderPaidEvent", "orderShippedEvent"),
    );
  });

  it("refuses what it cannot write as it should", () => {
    const file = (
      settings: string,
    ) => `const SETTINGS = { slug: "pay-order", trigger: { type: "http" } } as const;
const event = "order.paid";

@Workflow(${settings})
export class PayOrder {
  async run() {}
}
`;
    expect(apply(PAY, { kind: "workflow-name", workflow: 0, name: "x" }, file("SETTINGS"))).toEqual(
      {
        refused:
          "Les réglages de ce workflow ne sont pas écrits tels quels : modifiez-les dans la vue Code.",
      },
    );
    expect(
      apply(PAY, toShipped, file('{ slug: "pay-order", trigger: { type: "event", event } }')),
    ).toEqual({
      refused:
        "L'événement de ce workflow n'est pas écrit tel quel : modifiez-le dans la vue Code.",
    });
  });

  it("puts a property it adds after the comment that ends the line of the last one", () => {
    const rollback = { kind: "workflow-rollback", workflow: 0, rollbackOnFailure: false } as const;
    const settings = (last: string) =>
      `@Workflow({\n  slug: "c",\n  ${last}\n})\nexport class C {\n  async run() {}\n}\n`;
    expect(apply(PAY, rollback, settings('trigger: { type: "http" } /* http */'))).toBe(
      settings('trigger: { type: "http" }, /* http */\n  rollbackOnFailure: false'),
    );
    expect(apply(PAY, rollback, settings('trigger: { type: "http" } // http'))).toBe(
      settings('trigger: { type: "http" }, // http\n  rollbackOnFailure: false'),
    );
    expect(apply(PAY, rollback, settings('trigger: { type: "http" }, // http'))).toBe(
      settings('trigger: { type: "http" }, // http\n  rollbackOnFailure: false,'),
    );
    expect(apply(PAY, rollback, settings('trigger: { type: "http" } /* a */, /* b */ // c'))).toBe(
      settings('trigger: { type: "http" } /* a */, /* b */ // c\n  rollbackOnFailure: false,'),
    );
  });
});

describe("the event that starts a workflow", () => {
  it("changes only the workflow it is given: refused when another of the file reads the old event", () => {
    const second = (settings: string, run = "async run(input: Input) {}") => `

@Workflow({
${settings}
})
export class PayOrderV1Workflow {
  ${run}
}
`;
    // Started by the same event: both would need it, and one of them would read the wrong one.
    const two = payOrder(`${PAID_SETTINGS}\n  version: 2,`) + second(PAID_SETTINGS);
    expect(workflowsOf(PAY, two)).toHaveLength(2);
    expect(apply(PAY, toShipped, two)).toEqual({
      refused:
        "Un autre workflow de ce fichier lit aussi cet événement : changez-le dans la vue Code.",
    });
    // It reads only what is built on the old event, or this workflow: the refusal says so, the
    // event being nowhere in it.
    const otherBuilt = {
      refused:
        "Un autre workflow de ce fichier lit ce workflow, ou un type ou du code tirés du schéma de cet événement : changez l'événement dans la vue Code.",
    };
    // The other reads the type of the old event's schema.
    const typed =
      payOrder(PAID_SETTINGS) + second('  slug: "other",\n  trigger: { type: "manual" },');
    expect(apply(PAY, toShipped, typed)).toEqual(otherBuilt);
    // It reads both, the type first: it is told it reads the event.
    const both =
      payOrder(PAID_SETTINGS) +
      second(
        '  slug: "remind",\n  trigger: { type: "manual" },',
        "async run(input: Input) {\n    return waitFor(orderPaidEvent, {});\n  }",
      );
    expect(apply(PAY, toShipped, both)).toEqual({
      refused:
        "Un autre workflow de ce fichier lit aussi cet événement : changez-le dans la vue Code.",
    });
    // The other reads an interface built on that type, exported or not.
    for (const declared of ["interface", "export interface"]) {
      const built =
        payOrder(PAID_SETTINGS).replace(
          "\n@Workflow",
          `\n${declared} Context {\n  input: Input;\n}\n\n@Workflow`,
        ) +
        second(
          '  slug: "other",\n  trigger: { type: "manual" },',
          "async run(context: Context) {}",
        );
      expect(apply(PAY, toShipped, built), declared).toEqual(otherBuilt);
    }
    // Declared before the type it reads, in turn, or as an alias; and the type itself exported.
    for (const declared of [
      "interface Context {\n  input: Input;\n}",
      "type Context = { input: Input };",
      'interface Context {\n  id: Id;\n}\n\ntype Id = Input["order_id"];',
    ]) {
      const above =
        payOrder(PAID_SETTINGS).replace("\ntype Input", `\n${declared}\n\ntype Input`) +
        second(
          '  slug: "other",\n  trigger: { type: "manual" },',
          "async run(context: Context) {}",
        );
      expect(apply(PAY, toShipped, above), declared).toEqual(otherBuilt);
    }
    const exported = payOrder(PAID_SETTINGS).replace("type Input =", "export type Input =");
    expect(
      apply(PAY, toShipped, exported + second('  slug: "other",\n  trigger: { type: "manual" },')),
    ).toEqual(otherBuilt);
    expect(apply(PAY, toShipped, exported)).toContain(
      "export type Input = z.output<typeof orderShippedEvent.schema>;",
    );
    // Code at the top of the file built on that type (a function, a constant, a class, what
    // calls them in turn) that the other reads: its type would change under it.
    for (const [helper, run] of [
      [
        "function amountOf(input: Input) {\n  return input.amount;\n}",
        'async run() {\n    return amountOf({ order_id: "o", amount: 12 });\n  }',
      ],
      [
        'const empty: Input = { order_id: "", amount: 0 };',
        "async run() {\n    return empty.amount;\n  }",
      ],
      [
        "class Amounts {\n  of(input: Input) {\n    return input.amount;\n  }\n}",
        'async run() {\n    return new Amounts().of({ order_id: "o", amount: 12 });\n  }',
      ],
      [
        'export const twice = () => 2 * amountOf({ order_id: "o", amount: 1 });\n\nexport function amountOf(input: Input) {\n  return input.amount;\n}',
        "async run() {\n    return twice();\n  }",
      ],
      // Destructured: each name it gives.
      [
        'const { amount } = { order_id: "o", amount: 1 } as Input;',
        "async run() {\n    return amount;\n  }",
      ],
      [
        'const [first] = [{ order_id: "o", amount: 1 } as Input];',
        "async run() {\n    return first.amount;\n  }",
      ],
      // A class that injects this workflow, whose run takes the input.
      [
        "class Payer {\n  constructor(readonly pay: PayOrderWorkflow) {}\n}",
        'constructor(private readonly payer: Payer) {}\n  async run() {\n    await this.payer.pay.run({ order_id: "o", amount: 1 });\n  }',
      ],
    ]) {
      const read =
        payOrder(PAID_SETTINGS).replace("\n@Workflow", `\n${helper}\n\n@Workflow`) +
        second('  slug: "refund",\n  trigger: { type: "manual" },', run);
      expect(apply(PAY, toShipped, read), helper).toEqual(otherBuilt);
    }
    // The other reads this workflow's class itself: its run takes the input, whose type changes.
    for (const run of [
      'constructor(private readonly pay: PayOrderWorkflow) {}\n  async run() {\n    await this.pay.run({ order_id: "o", amount: 1 });\n  }',
      'async run(input: Parameters<PayOrderWorkflow["run"]>[0]) {}',
      'async run() {\n    return new PayOrderWorkflow().run({ order_id: "o", amount: 1 });\n  }',
    ]) {
      const calls =
        payOrder(PAID_SETTINGS) + second('  slug: "b",\n  trigger: { type: "manual" },', run);
      expect(apply(PAY, toShipped, calls), run).toEqual(otherBuilt);
    }
    // Read by this workflow alone, that code (a type built in turn on the input, a function)
    // follows the type, as it is written.
    const built =
      'type Id = Input["order_id"];\n\nfunction idOf(input: Input): Id {\n  return input.order_id;\n}';
    const own =
      payOrder(PAID_SETTINGS)
        .replace("\n@Workflow", `\n${built}\n\n@Workflow`)
        .replace("async run(input: Input) {}", "async run(input: Input) {\n    idOf(input);\n  }") +
      second('  slug: "other",\n  trigger: { type: "manual" },', "async run() {}");
    const followed = apply(PAY, toShipped, own) as string;
    expect(followed).toContain("type Input = z.output<typeof orderShippedEvent.schema>;");
    expect(followed).toContain(built);
    // Code of the file out of the workflow reads it.
    const helper = payOrder(PAID_SETTINGS).replace(
      "\n@Workflow",
      "\nconst parse = (value: unknown) => orderPaidEvent.schema.parse(value);\n\n@Workflow",
    );
    expect(apply(PAY, toShipped, helper)).toEqual({
      refused:
        "Du code de ce fichier hors de ce workflow lit aussi cet événement : changez-le dans la vue Code.",
    });
    // A method of a constant of the file takes a parameter named like the new event: the file
    // declares the constant only, and the new event is imported.
    const handlers = payOrder(PAID_SETTINGS).replace(
      "\n@Workflow",
      "\nconst handlers = {\n  on(orderShippedEvent: unknown) {\n    return orderShippedEvent;\n  },\n};\n\n@Workflow",
    );
    const imported = apply(PAY, toShipped, handlers) as string;
    expect(imported).toContain(SHIPPED_IMPORT);
    expect(imported).toContain("input: orderShippedEvent.schema,");
    // The other reads nothing of it: only this workflow and the type it alone reads change.
    const apart =
      payOrder(PAID_SETTINGS) +
      second('  slug: "other",\n  trigger: { type: "manual" },', "async run() {}");
    const changed = apply(PAY, toShipped, apart) as string;
    expect(changed).toBe(
      apart.replace(PAID_IMPORT, SHIPPED_IMPORT).replaceAll("orderPaidEvent", "orderShippedEvent"),
    );
    const [first, other] = workflowsOf(PAY, changed) as IndexedWorkflow[];
    expect(first?.trigger).toMatchObject({ reference: { local: "orderShippedEvent" } });
    expect(other?.trigger).toEqual({ type: "manual" });
  });

  it("follows an input that is the old event's schema, the event named by a string", () => {
    const text = payOrder(
      '  slug: "pay-order",\n  trigger: { type: "event", event: "order.paid" },\n  input: orderPaidEvent.schema,',
    );
    const shipped = apply(PAY, toShipped, text) as string;
    expect(shipped).toContain('trigger: { type: "event", event: orderShippedEvent.name },');
    expect(shipped).toContain("input: orderShippedEvent.schema,");
    expect(shipped).toContain("type Input = z.output<typeof orderShippedEvent.schema>;");
    expect(shipped).toContain(SHIPPED_IMPORT);
    expect(shipped).not.toContain("orderPaidEvent");
    // Its input says the new event already: only its trigger changes.
    const already = payOrder(
      '  slug: "pay-order",\n  trigger: { type: "event", event: "order.shipped" },\n  input: orderShippedEvent.schema,',
      SHIPPED_IMPORT,
    ).replace("typeof orderPaidEvent", "typeof orderShippedEvent");
    expect(apply(PAY, toShipped, already)).toBe(
      already.replace('event: "order.shipped"', "event: orderShippedEvent.name"),
    );
    // The string names another event than the one whose schema the input is: that one is the old
    // event, which the new one replaces in the input, its type and its import.
    const delivered = payOrder(
      '  slug: "pay-order",\n  trigger: { type: "event", event: "order.paid" },\n  input: orderDeliveredEvent.schema,',
      'import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";',
    ).replaceAll("orderPaidEvent", "orderDeliveredEvent");
    const replaced = apply(PAY, toShipped, delivered) as string;
    expect(replaced).toContain('trigger: { type: "event", event: orderShippedEvent.name },');
    expect(replaced).toContain("input: orderShippedEvent.schema,");
    expect(replaced).toContain("type Input = z.output<typeof orderShippedEvent.schema>;");
    expect(replaced).toContain(SHIPPED_IMPORT);
    expect(replaced).not.toContain("orderDeliveredEvent");
  });

  it("refuses a run whose input is typed otherwise than on the old event's schema: tsc would not say it", () => {
    const refused = {
      refused:
        "Le type que run donne à son entrée n'est pas tiré du schéma de son événement : changez l'événement dans la vue Code.",
    };
    const ALIAS = "type Input = z.output<typeof orderPaidEvent.schema>;";
    /** PAY, its type `Input` and its run as given, its input the old event's schema. */
    const typed = (types: string, run: string, imports = PAID_IMPORT) =>
      payOrder(PAID_SETTINGS, imports)
        .replace(ALIAS, types)
        .replace("async run(input: Input) {}", run);
    for (const text of [
      // An interface written by hand, which `implements WorkflowRun<Input>` would name too.
      typed(
        "interface Input {\n  order_id: string;\n  amount: number;\n}",
        "async run(input: Input) {\n    return input.amount.toFixed(2);\n  }",
      ),
      // A type written in place, a type of another file, any, another event's schema.
      typed(ALIAS, "async run(input: { order_id: string; amount: number }) {}"),
      typed(
        "",
        "async run(input: PaidInput) {}",
        `${PAID_IMPORT}\nimport type { PaidInput } from "#src/orders/types";`,
      ),
      typed(ALIAS, "async run(input: any) {}"),
      typed(ALIAS, "async run(input: z.output<typeof orderDeliveredEvent.schema>) {}"),
    ]) {
      expect(workflowOf(PAY, text).inputOf, text).toBeUndefined();
      expect(apply(PAY, toShipped, text), text).toEqual(refused);
    }
    // What follows the schema: the type the file builds on it, in turn, or read in place, none,
    // unknown, a pattern typed on it.
    for (const text of [
      payOrder(PAID_SETTINGS),
      typed(
        `${ALIAS}\n\ninterface Context {\n  input: Input;\n}`,
        "async run(context: Context) {}",
      ),
      typed("", "async run(input: z.output<typeof orderPaidEvent.schema>) {}"),
      typed(ALIAS, "async run() {}"),
      typed("", "async run(raw: unknown) {}"),
      typed(ALIAS, "async run({ order_id }: Input) {}"),
    ]) {
      expect(workflowOf(PAY, text).inputOf, text).toBe("event");
      expect(apply(PAY, toShipped, text), text).toContain("input: orderShippedEvent.schema,");
    }
    expect(
      apply(
        PAY,
        toShipped,
        typed("", "async run(input: z.output<typeof orderPaidEvent.schema>) {}"),
      ),
    ).toContain("async run(input: z.output<typeof orderShippedEvent.schema>) {}");
    // defineWorkflow types its run on its input's schema: tsc checks a type written by hand there.
    const defined = `import { defineWorkflow } from "@repo/workflow";

${PAID_IMPORT}

export const payOrder = defineWorkflow({
  slug: "pay-order",
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
  async run(_ctx, input: { order_id: string }) {},
});
`;
    expect(workflowOf(PAY, defined).inputOf).toBe("event");
    expect(apply(PAY, toShipped, defined)).toContain("input: orderShippedEvent.schema,");
  });

  it("refuses a new event whose name a variable of this workflow takes where the old one's schema is read", () => {
    const hidden = {
      refused:
        "Ce workflow a déjà une variable orderShippedEvent : changez l'événement dans la vue Code.",
    };
    const ran = (run: string) => payOrder(PAID_SETTINGS).replace("async run(input: Input) {}", run);
    for (const run of [
      // A constant of run, a parameter of it, one declared after the read in its block.
      "async run(input: Input) {\n    const orderShippedEvent = await this.lookup();\n    return orderPaidEvent.schema.parse(orderShippedEvent);\n  }",
      "async run(input: Input, orderShippedEvent?: unknown) {\n    return orderPaidEvent.schema.parse(orderShippedEvent);\n  }",
      "async run(input: Input) {\n    const parsed = orderPaidEvent.schema.parse(input);\n    const orderShippedEvent = parsed;\n    return orderShippedEvent;\n  }",
      // A parameter of a step, of a function in run, the variable of a loop.
      "async run(input: Input) {\n    await this.check(input);\n  }\n\n  @Step()\n  async check(orderShippedEvent: unknown) {\n    return orderPaidEvent.schema.parse(orderShippedEvent);\n  }",
      "async run(input: Input) {\n    const parse = (orderShippedEvent: unknown) => orderPaidEvent.schema.parse(orderShippedEvent);\n    return parse(input);\n  }",
      "async run(input: Input) {\n    for (const orderShippedEvent of [input]) orderPaidEvent.schema.parse(orderShippedEvent);\n  }",
    ]) {
      expect(apply(PAY, toShipped, ran(run)), run).toEqual(hidden);
    }
    // In a block apart from the read, the variable hides nothing there.
    const apart = apply(
      PAY,
      toShipped,
      ran(
        "async run(input: Input) {\n    if (input.amount > 0) {\n      const orderShippedEvent = 1;\n      void orderShippedEvent;\n    }\n    return orderPaidEvent.schema.parse(input);\n  }",
      ),
    ) as string;
    expect(apart).toContain("return orderShippedEvent.schema.parse(input);");
    expect(apart).toContain("const orderShippedEvent = 1;");
    // The parameter of a callback in a loop's list, or of a method of a constant: no code at the
    // read sees it.
    for (const run of [
      "async run(input: Input) {\n    for (const line of input.lines.filter((orderShippedEvent) => orderShippedEvent.paid)) {\n      orderPaidEvent.schema.parse(line);\n    }\n  }",
      "async run(input: Input) {\n    const fmt = { on(orderShippedEvent: unknown) { return orderShippedEvent; } };\n    return orderPaidEvent.schema.parse(fmt.on(input));\n  }",
    ]) {
      expect(apply(PAY, toShipped, ran(run)), run).toContain("orderShippedEvent.schema.parse(");
    }
  });

  it("refuses an input that is not the old event's schema: a schema of its own stays", () => {
    const refused = {
      refused:
        "L'entrée de ce workflow ne vient pas de son événement : changez-la dans la vue Code.",
    };
    for (const settings of [
      // A schema of its own, as legacy-sync has.
      '  slug: "pay-order",\n  trigger: { type: "event", event: "order.paid" },\n  input: z.object({ order_id: z.string() }),',
      // The schema of another event, or another schema.
      '  slug: "pay-order",\n  trigger: { type: "event", event: orderPaidEvent.name },\n  input: orderDeliveredEvent.schema,',
      '  slug: "pay-order",\n  trigger: { type: "event", event: orderPaidEvent.name },\n  input: checkoutInput,',
      // No input.
      '  slug: "pay-order",\n  trigger: { type: "event", event: orderPaidEvent.name },',
    ]) {
      expect(apply(PAY, toShipped, payOrder(settings)), settings).toEqual(refused);
    }
    // An event read from a namespace is not one the writer names.
    const namespace = payOrder(
      '  slug: "pay-order",\n  trigger: { type: "event", event: events.orderPaidEvent.name },\n  input: events.orderPaidEvent.schema,',
      'import * as events from "#src/orders/events/order-paid.event";',
    );
    expect(apply(PAY, toShipped, namespace)).toEqual({
      refused:
        "L'événement de ce workflow n'est pas écrit tel quel : modifiez-le dans la vue Code.",
    });
  });

  it("refuses another event of the same name from another module, and leaves the same one", () => {
    const text = payOrder(
      '  slug: "pay-order",\n  trigger: { type: "event", event: event.name },\n  input: event.schema,',
      'import { event } from "#src/a/a.event";',
    ).replace("typeof orderPaidEvent", "typeof event");
    expect(
      apply(
        PAY,
        { kind: "workflow-event", workflow: 0, event: { local: "event", from: "#src/b/b.event" } },
        text,
      ),
    ).toEqual({
      refused:
        "Un autre événement porte déjà le nom event dans ce fichier : changez-le dans la vue Code.",
    });
    // The same event, imported by another path to its file: nothing to change.
    expect(
      editWorkflow(PAY, text.replace('"#src/a/a.event"', '"../../a/a.event"'), {
        kind: "workflow-event",
        workflow: 0,
        event: { local: "event", from: "#src/a/a.event" },
      }),
    ).toEqual({ changes: [] });
  });

  it("keeps the old event's import while the run still reads it, and replaces an alias", () => {
    const text = `import { emit } from "@repo/workflow";

${PAID_IMPORT}

@Workflow({
  slug: "pay-order",
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
})
export class PayOrder {
  async run() {
    await emit(orderPaidEvent, {});
  }
}
`;
    const out = apply(PAY, toShipped, text) as string;
    expect(out).toContain(`${PAID_IMPORT}\n${SHIPPED_IMPORT}`);
    expect(out).toContain("await emit(orderPaidEvent, {});");
    expect(out).toContain("input: orderShippedEvent.schema,");
    const alias = text
      .replace("{ orderPaidEvent }", "{ orderPaidEvent as paid }")
      .replace("await emit(orderPaidEvent, {});", "")
      .replaceAll("orderPaidEvent.", "paid.");
    const replaced = apply(PAY, toShipped, alias) as string;
    expect(replaced).toContain(SHIPPED_IMPORT);
    expect(replaced).toContain("input: orderShippedEvent.schema,");
    expect(replaced).not.toMatch(/paid\b|orderPaidEvent/);
  });

  it("refuses a run that reads the old event and its schema, and follows its schema alone", () => {
    const twice = (run: string) => `import { emit, waitFor } from "@repo/workflow";
import type { z } from "zod";

${PAID_IMPORT}

@Workflow({
  slug: "pay-in-two",
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
})
export class PayInTwoWorkflow {
  async run(raw: unknown) {
    ${run}
  }
}
`;
    // It waits for the old event again, or emits it, and parses with its schema: that schema is
    // the old event's there, which the new one's would parse wrongly, and tsc would not say.
    for (const run of [
      'const second = await waitFor(orderPaidEvent, { timeout: "30d" });\n    return orderPaidEvent.schema.parse(second);',
      "await emit(orderPaidEvent, orderPaidEvent.schema.parse(raw));",
    ]) {
      expect(apply(PAY, toShipped, twice(run)), run).toEqual({
        refused:
          "Ce workflow lit aussi l'ancien événement et son schéma : changez-le dans la vue Code.",
      });
    }
    // Its schema alone is its input's: it follows the input.
    const alone = apply(
      PAY,
      toShipped,
      twice("const second: unknown = raw;\n    return orderPaidEvent.schema.parse(second);"),
    ) as string;
    expect(alone).toContain("return orderShippedEvent.schema.parse(second);");
    expect(alone).not.toContain("orderPaidEvent");
    // A type read on it follows, beside the old event: tsc says what no longer fits.
    const typed = apply(
      PAY,
      toShipped,
      twice(
        "const second: z.output<typeof orderPaidEvent.schema> | null = await waitFor(orderPaidEvent);\n    return second;",
      ),
    ) as string;
    expect(typed).toContain(
      "const second: z.output<typeof orderShippedEvent.schema> | null = await waitFor(orderPaidEvent);",
    );
    expect(typed).toContain("input: orderShippedEvent.schema,");
    expect(typed).toContain(PAID_IMPORT);
    expect(typed).toContain(SHIPPED_IMPORT);
  });

  it("reads as code an event or an input that a spread or a computed key after it may give", () => {
    const text = (settings: string) =>
      payOrder(settings).replace(
        "\n@Workflow",
        "\nconst overrides = {} as { input?: z.ZodType };\n\n@Workflow",
      );
    const event = {
      refused:
        "L'événement de ce workflow n'est pas écrit tel quel : modifiez-le dans la vue Code.",
    };
    const input = {
      refused:
        "L'entrée de ce workflow ne vient pas de son événement : changez-la dans la vue Code.",
    };
    for (const [settings, refused] of [
      [`${PAID_SETTINGS}\n  ...overrides,`, event],
      [`${PAID_SETTINGS}\n  [key]: 1,`, event],
      [
        '  slug: "pay-order",\n  trigger: { type: "event", event: orderPaidEvent.name, ...overrides },\n  input: orderPaidEvent.schema,',
        event,
      ],
      [
        '  slug: "pay-order",\n  input: orderPaidEvent.schema,\n  ...overrides,\n  trigger: { type: "event", event: orderPaidEvent.name },',
        input,
      ],
    ] as const) {
      expect(workflowOf(PAY, text(settings)), settings).not.toHaveProperty("inputOf");
      expect(apply(PAY, toShipped, text(settings)), settings).toEqual(refused);
    }
    // Written before them, it gives neither: they say them after it.
    const first = text(`  ...overrides,\n${PAID_SETTINGS}`);
    expect(workflowOf(PAY, first).inputOf).toBe("event");
    expect(apply(PAY, toShipped, first)).toContain("input: orderShippedEvent.schema,");
  });

  it("writes the import of an event's module once, with the other names it gives", () => {
    const ALL = "#src/orders/events/all.event";
    const together = payOrder(
      PAID_SETTINGS,
      `import { orderPaidEvent, orderShippedEvent as shipped } from "${ALL}";`,
    );
    const delivered = apply(
      PAY,
      { kind: "workflow-event", workflow: 0, event: { local: "orderDeliveredEvent", from: ALL } },
      together,
    ) as string;
    expect(delivered).toContain(
      `import { orderDeliveredEvent, orderShippedEvent as shipped } from "${ALL}";`,
    );
    expect(delivered).toContain("input: orderDeliveredEvent.schema,");
    expect(delivered).not.toContain("orderPaidEvent");
    // The new event's module imported already: its name goes there, the old line goes.
    const typed = payOrder(
      PAID_SETTINGS,
      `${PAID_IMPORT}\nimport { type OrderShipped } from "#src/orders/events/order-shipped.event";`,
    );
    const shipped = apply(PAY, toShipped, typed) as string;
    expect(shipped).toContain(
      'import { type OrderShipped, orderShippedEvent } from "#src/orders/events/order-shipped.event";',
    );
    expect(shipped).not.toContain("order-paid.event");
    expect(shipped.match(/order-shipped\.event/g)).toHaveLength(1);
    // Other names of the old event's module stay on its line, in its braces or as its default
    // import: the new event is imported apart.
    const reading = (imports: string) =>
      payOrder(PAID_SETTINGS, imports).replace(
        "async run(input: Input)",
        "async run(input: Input, paid?: OrderPaid)",
      );
    const PAID_MODULE = '"#src/orders/events/order-paid.event"';
    for (const [imports, kept] of [
      [
        `import { orderPaidEvent, type OrderPaid } from ${PAID_MODULE};`,
        `import { type OrderPaid } from ${PAID_MODULE};`,
      ],
      [
        `import OrderPaid, { orderPaidEvent } from ${PAID_MODULE};`,
        `import OrderPaid from ${PAID_MODULE};`,
      ],
    ] as const) {
      const out = apply(PAY, toShipped, reading(imports)) as string;
      expect(out, imports).toContain(kept);
      expect(out, imports).toContain(SHIPPED_IMPORT);
      expect(out, imports).not.toContain("orderPaidEvent");
    }
  });
});
