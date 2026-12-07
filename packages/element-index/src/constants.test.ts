import { describe, expect, it } from "vitest";

import { constantsOf, importedNames } from "./constants";

describe("the constants of a file (P12 A)", () => {
  it("gives a number, a string or a boolean declared at the top, with its comment and its place", () => {
    const text = `import { Workflow } from "@repo/workflow";

/** The risk score over which a person checks the payment. */
const RISK_REVIEW = 70;
// What a refused card says.
// On two lines.
export const DECLINED = "declined";
const STRICT = true;
const TEMPLATE = \`plain\`;
const BELOW = -1;
const TRIES = 3 as const;
`;
    expect(constantsOf(text)).toEqual([
      {
        name: "RISK_REVIEW",
        value: "70",
        comment: "The risk score over which a person checks the payment.",
        exported: false,
        line: 4,
        character: 6,
      },
      {
        name: "DECLINED",
        value: '"declined"',
        comment: "What a refused card says. On two lines.",
        exported: true,
        line: 7,
        character: 13,
      },
      { name: "STRICT", value: "true", exported: false, line: 8, character: 6 },
      { name: "TEMPLATE", value: "`plain`", exported: false, line: 9, character: 6 },
      { name: "BELOW", value: "-1", exported: false, line: 10, character: 6 },
      { name: "TRIES", value: "3", exported: false, line: 11, character: 6 },
    ]);
  });

  it("leaves out a list, an object, a computation, a let, a name in a block and a comment apart", () => {
    const text = `const REMINDERS = ["1d", "3d"] as const;
const LIMITS = { low: 1 };
const DAY = 24 * 3600;
const AT = \`\${DAY}s\`;
let COUNT = 1;
const A = 1, B = 2;
function inside() {
  const LOCAL = 1;
}
/** Far from it. */

const ALONE = 5;
`;
    expect(constantsOf(text)).toEqual([
      { name: "ALONE", value: "5", exported: false, line: 12, character: 6 },
    ]);
  });

  it("names what a file imports, an alias by both its names, and the file it comes from", () => {
    const path = "apps/api/src/orders/workflows/checkout.workflow.ts";
    const text = `import { RISK_REVIEW, TRIES as ATTEMPTS } from "#src/orders/limits";
import { DECLINED } from "../payments";
import { z } from "zod";
import config from "./config";
`;
    expect(importedNames(path, text)).toEqual([
      { local: "RISK_REVIEW", imported: "RISK_REVIEW", file: "apps/api/src/orders/limits" },
      { local: "ATTEMPTS", imported: "TRIES", file: "apps/api/src/orders/limits" },
      { local: "DECLINED", imported: "DECLINED", file: "apps/api/src/orders/payments" },
      { local: "z", imported: "z" },
    ]);
  });
});
