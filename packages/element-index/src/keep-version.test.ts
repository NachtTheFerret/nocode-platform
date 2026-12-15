import { describe, expect, it } from "vitest";

import {
  breakingWithoutVersion,
  keepVersion,
  type KeptVersion,
  restoreVersion,
  versionStarts,
} from "./keep-version";
import { readFile } from "./read-file";
import { said } from "./say";

const PATH = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const MODULE = {
  path: "apps/api/src/orders/orders.module.ts",
  text: `import { Module } from "@nestjs/common";

import { ShipOrderWorkflow } from "#src/orders/workflows/ship-order.workflow";

@Module({
  providers: [ShipOrderWorkflow],
})
export class OrdersModule {}
`,
};

/** The workflow, its decorator as given, its run the steps given. */
const source = (steps: string[], settings = `  slug: "ship-order",\n  version: 1,`) =>
  `import { step, Workflow } from "@repo/workflow";

@Workflow({
${settings}
  trigger: { type: "event", event: "order.paid" },
})
export class ShipOrderWorkflow {
  async run() {
${steps.map((key) => `    await step("${key}", async () => "${key}");`).join("\n")}
  }
}
`;

const BEFORE = source(["reserve", "label"]);

function kept(after: string, before = BEFORE) {
  const result = keepVersion({ path: PATH, before, after, module: MODULE });
  expect(result).toBeDefined();
  expect(result).not.toHaveProperty("refused");
  return result as KeptVersion;
}

const textOf = (result: KeptVersion, path: string) =>
  result.files.find((file) => file.path === path)?.text ?? "";

describe("keepVersion", () => {
  it("keeps the old code under its number, and gives the new code the next one", () => {
    const result = kept(source(["reserve"]));

    expect(result).toMatchObject({
      slug: "ship-order",
      kept: 1,
      version: 2,
      reasons: [said("change.step.removed", { name: "label" })],
      keptPath: "apps/api/src/orders/workflows/ship-order.v1.workflow.ts",
    });
    const keptCode = textOf(result, result.keptPath);
    expect(keptCode).toContain("export class ShipOrderWorkflowV1 {");
    expect(keptCode).not.toMatch(/\bShipOrderWorkflow\b/);
    const [keptWorkflow] = readFile(result.keptPath, keptCode).elements;
    expect(keptWorkflow).toMatchObject({ slug: "ship-order", version: 1 });

    const [now] = readFile(PATH, textOf(result, PATH)).elements;
    expect(now).toMatchObject({ slug: "ship-order", version: 2 });
    expect(textOf(result, PATH)).toBe(source(["reserve"], `  slug: "ship-order",\n  version: 2,`));
  });

  it("lists the kept class in the module, imported from its file", () => {
    const module = textOf(kept(source(["reserve"])), MODULE.path);

    expect(module).toContain(
      `import { ShipOrderWorkflowV1 } from "#src/orders/workflows/ship-order.v1.workflow";`,
    );
    expect(module).toContain("providers: [ShipOrderWorkflow, ShipOrderWorkflowV1],");
  });

  it("writes the next number after the slug when the decorator gives none", () => {
    const before = source(["reserve", "label"], `  slug: "ship-order",`);
    const result = kept(source(["reserve"], `  slug: "ship-order",`), before);

    expect(result).toMatchObject({ kept: 1, version: 2 });
    expect(textOf(result, PATH)).toContain(`  slug: "ship-order",\n  version: 2,\n`);
  });

  it("writes nothing for a compatible change, a number raised already, or a kept version", () => {
    const grown = source(["reserve", "label", "notify"]);
    expect(
      keepVersion({ path: PATH, before: BEFORE, after: grown, module: MODULE }),
    ).toBeUndefined();

    const raised = source(["reserve"], `  slug: "ship-order",\n  version: 2,`);
    expect(
      keepVersion({ path: PATH, before: BEFORE, after: raised, module: MODULE }),
    ).toBeUndefined();

    const keptPath = "apps/api/src/orders/workflows/ship-order.v1.workflow.ts";
    expect(
      keepVersion({ path: keptPath, before: BEFORE, after: source(["reserve"]), module: MODULE }),
    ).toBeUndefined();
  });

  it("refuses a workflow written with defineWorkflow, whose class it cannot rename", () => {
    const define = (steps: string[]) => `import { defineWorkflow, step } from "@repo/workflow";

export const shipOrder = defineWorkflow({
  slug: "ship-order",
  version: 1,
  trigger: { type: "event", event: "order.paid" },
  run: async () => {
${steps.map((key) => `    await step("${key}", async () => "${key}");`).join("\n")}
  },
});
`;
    expect(
      keepVersion({
        path: PATH,
        before: define(["reserve", "label"]),
        after: define(["reserve"]),
        module: MODULE,
      }),
    ).toEqual({
      refused: `${PATH} is not a @Workflow class: keep the old version by hand.`,
    });
  });
});

describe("breakingWithoutVersion", () => {
  const history = (...texts: (string | null)[]) =>
    texts.map((text, at) => ({ commit: `${at + 1}`.repeat(40), text }));

  it("is an error when the code of a version breaks against the commit where it started", () => {
    const now = source(["reserve"]);

    expect(breakingWithoutVersion(PATH, now, history(now, BEFORE))).toEqual({
      severity: "error",
      code: "breaking-without-version",
      ...said("problem.breaking", {
        reasons: "step label removed",
        commit: "2222222",
        kept: 1,
        file: "ship-order.v1.workflow.ts",
        version: 2,
      }),
      message:
        "Breaking change without a new version: step label removed since commit 2222222, where version 1 started. The runs started before would no longer find their steps: keep the old code in ship-order.v1.workflow.ts and move to version 2.",
      reasons: [said("change.step.removed", { name: "label" })],
      path: PATH,
      at: readFile(PATH, now).elements[0]!.at,
      since: "2".repeat(40),
    });
  });

  it("compares with the first commit of the version, past the compatible ones and the older versions", () => {
    const v2 = (steps: string[]) => source(steps, `  slug: "ship-order",\n  version: 2,`);
    const now = v2(["reserve"]);
    const started = v2(["reserve", "label"]);
    const grown = v2(["reserve", "label", "notify"]);

    expect(
      breakingWithoutVersion(PATH, now, history(now, grown, started, BEFORE))?.message,
    ).toContain("step label removed since commit 3333333, where version 2 started");
    // Each change compatible with where the version started: nothing to say.
    expect(breakingWithoutVersion(PATH, grown, history(grown, started, BEFORE))).toBeUndefined();
  });

  it("says nothing of a new version, a workflow just written, a kept version or a file gone", () => {
    const raised = source(["reserve"], `  slug: "ship-order",\n  version: 2,`);
    expect(breakingWithoutVersion(PATH, raised, history(raised, BEFORE))).toBeUndefined();
    expect(breakingWithoutVersion(PATH, BEFORE, history(BEFORE))).toBeUndefined();
    expect(breakingWithoutVersion(PATH, BEFORE, [])).toBeUndefined();
    const kept = "apps/api/src/orders/workflows/ship-order.v1.workflow.ts";
    expect(breakingWithoutVersion(kept, source(["reserve"]), history(BEFORE))).toBeUndefined();
    // Deleted then written again: the version starts at the new file.
    const now = source(["reserve"]);
    expect(breakingWithoutVersion(PATH, now, history(now, null, BEFORE))).toBeUndefined();
  });
});

describe("the code « Créer la version N » keeps", () => {
  it("is the newest of the version still compatible with where it started", () => {
    const grown = source(["reserve", "label", "notify"]);
    const broken = source(["reserve", "notify"]);
    const history = [
      { commit: "3".repeat(40), text: broken },
      { commit: "2".repeat(40), text: grown },
      { commit: "1".repeat(40), text: BEFORE },
    ];

    expect(breakingWithoutVersion(PATH, broken, history)).toMatchObject({
      message: expect.stringContaining("since commit 1111111, where version 1 started"),
      since: "2".repeat(40),
    });
  });
});

describe("restoreVersion", () => {
  const keptPath = "apps/api/src/orders/workflows/ship-order.v1.workflow.ts";

  it("keeps the code of a version a commit had in the workflow's file, its class renamed", () => {
    expect(restoreVersion({ path: PATH, text: BEFORE, version: 1, module: MODULE })).toEqual({
      keptPath,
      files: [
        {
          path: keptPath,
          text: BEFORE.replaceAll("ShipOrderWorkflow", "ShipOrderWorkflowV1"),
          added: true,
        },
        {
          path: MODULE.path,
          text: textOf(kept(source(["reserve"])), MODULE.path),
          added: false,
        },
      ],
    });
  });

  it("brings back a kept version as it was, its class listed again in the module", () => {
    const retired = BEFORE.replaceAll("ShipOrderWorkflow", "ShipOrderWorkflowV1");
    const restored = restoreVersion({ path: keptPath, text: retired, version: 1, module: MODULE });

    expect(restored).toMatchObject({
      keptPath,
      files: [{ path: keptPath, text: retired, added: true }, { path: MODULE.path }],
    });
    expect("files" in restored! && restored.files[1]!.text).toContain(
      "providers: [ShipOrderWorkflow, ShipOrderWorkflowV1],",
    );
  });

  it("refuses a file that does not declare that version", () => {
    expect(restoreVersion({ path: PATH, text: BEFORE, version: 3, module: MODULE })).toEqual({
      refused: `${PATH} does not declare version 3 of this workflow.`,
    });
  });
});

describe("versionStarts", () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T10:00:00.000Z`;
  const v = (version: number, steps: string[]) =>
    source(steps, `  slug: "ship-order",\n  version: ${version},`);

  it("gives each version the oldest commit that has it, and why it followed the one before", () => {
    const history = [
      { commit: "5".repeat(40), at: at(5), text: v(3, ["reserve", "pack"]) },
      { commit: "4".repeat(40), at: at(4), text: v(3, ["reserve"]) },
      { commit: "3".repeat(40), at: at(3), text: v(2, ["reserve", "label", "notify"]) },
      { commit: "2".repeat(40), at: at(2), text: v(2, ["reserve", "label"]) },
      { commit: "1".repeat(40), at: at(1), text: BEFORE.replace(`"label"`, `"print"`) },
    ];

    expect(versionStarts(PATH, history)).toEqual({
      versions: [
        {
          version: 3,
          commit: "4".repeat(40),
          at: at(4),
          reasons: [
            said("change.step.removed", { name: "label" }),
            said("change.step.removed", { name: "notify" }),
          ],
        },
        {
          version: 2,
          commit: "2".repeat(40),
          at: at(2),
          reasons: [said("change.step.removed", { name: "print" })],
        },
        { version: 1, commit: "1".repeat(40), at: at(1), reasons: null },
      ],
      complete: true,
    });
  });

  it("stops where the file was not there, and says when the oldest commit read may not be its start", () => {
    const history = [
      { commit: "3".repeat(40), at: at(3), text: v(2, ["reserve"]) },
      { commit: "2".repeat(40), at: at(2), text: null },
      { commit: "1".repeat(40), at: at(1), text: BEFORE },
    ];
    expect(versionStarts(PATH, history)).toEqual({
      versions: [{ version: 2, commit: "3".repeat(40), at: at(3), reasons: null }],
      complete: true,
    });
    // The bound of the history reached: the oldest version read may have started before.
    expect(versionStarts(PATH, history.slice(0, 1), { bounded: true })).toEqual({
      versions: [{ version: 2, commit: "3".repeat(40), at: at(3), reasons: null }],
      complete: false,
    });
    // A version raised by hand with no breaking change has no reason.
    expect(
      versionStarts(PATH, [
        { commit: "2".repeat(40), at: at(2), text: v(2, ["reserve", "label"]) },
        { commit: "1".repeat(40), at: at(1), text: BEFORE },
      ]).versions[0]!.reasons,
    ).toEqual([]);
  });
});
