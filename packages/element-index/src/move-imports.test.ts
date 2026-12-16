import { describe, expect, it } from "vitest";

import {
  importPattern,
  importPatterns,
  importsAfterMove,
  importTargets,
  namesFile,
  readsImports,
} from "./move-imports";

const SHIP = "apps/api/src/orders/ship-order.workflow.ts";
const MOVED = { from: SHIP, to: "apps/api/src/orders/workflows/ship-order.workflow.ts" };

describe("the imports a move of a file changes (F-deplacer)", () => {
  it("names the file moved at its new place, as each import named it: relative, #src, its quotes", () => {
    const module = `import { Module } from "@nestjs/common";

import { ShipOrderWorkflow } from "./ship-order.workflow";
import type { ShipOrder } from '#src/orders/ship-order.workflow';
export * from "./ship-order.workflow";
const lazy = () => import("./ship-order.workflow");

@Module({ providers: [ShipOrderWorkflow] })
export class OrdersModule {}
`;
    const after = importsAfterMove("apps/api/src/orders/orders.module.ts", module, MOVED);
    expect(after.rewritten).toBe(4);
    expect(after.text).toBe(
      module
        .replace(
          '"./ship-order.workflow";\nimport type',
          '"./workflows/ship-order.workflow";\nimport type',
        )
        .replace("'#src/orders/ship-order.workflow'", "'#src/orders/workflows/ship-order.workflow'")
        .replace(
          'export * from "./ship-order.workflow"',
          'export * from "./workflows/ship-order.workflow"',
        )
        .replace('import("./ship-order.workflow")', 'import("./workflows/ship-order.workflow")'),
    );

    // From another folder: up, then down.
    const test = `import { ShipOrderWorkflow } from "../orders/ship-order.workflow";\n`;
    expect(importsAfterMove("apps/api/src/billing/charge.ts", test, MOVED).text).toBe(
      `import { ShipOrderWorkflow } from "../orders/workflows/ship-order.workflow";\n`,
    );
  });

  it("leaves the imports of other files, of packages and written otherwise as they are", () => {
    const text = `import { z } from "zod";
import { db } from "@repo/db";
import { other } from "./ship-order.workflow.helpers";
import { near } from "./ship-order";
const name = "./ship-order.workflow";
const required = require("./ship-order.workflow");
const dynamic = import(name);
`;
    expect(importsAfterMove("apps/api/src/orders/orders.module.ts", text, MOVED)).toEqual({
      text,
      rewritten: 0,
    });
  });

  it("names the file moved by its extension when the import writes it, and by its folder for an index", () => {
    const styles = { from: "apps/web/src/styles.css", to: "apps/web/src/theme/styles.css" };
    expect(importsAfterMove("apps/web/src/main.tsx", 'import "./styles.css";\n', styles).text).toBe(
      'import "./theme/styles.css";\n',
    );

    const index = { from: "apps/api/src/billing/index.ts", to: "apps/api/src/invoices/index.ts" };
    expect(
      importsAfterMove("apps/api/src/app.module.ts", 'export * from "./billing";\n', index).text,
    ).toBe('export * from "./invoices";\n');
    // Renamed, it is no index any more: named by its path.
    const renamed = { from: index.from, to: "apps/api/src/billing/billing.ts" };
    expect(
      importsAfterMove("apps/api/src/app.module.ts", 'export * from "./billing";\n', renamed).text,
    ).toBe('export * from "./billing/billing";\n');
  });

  it("names its own imports from its new folder, those of #src as they were while it stays in its application", () => {
    const own = `import { Step } from "@repo/workflow";

import { Invoices } from "#src/billing/functions/invoices.function";
import { RISK } from "./risk";
import { carrier } from "../shipping/carrier";
`;
    const after = importsAfterMove(SHIP, own, MOVED);
    expect(after.rewritten).toBe(2);
    expect(after.text).toBe(
      own
        .replace('"./risk"', '"../risk"')
        .replace('"../shipping/carrier"', '"../../shipping/carrier"'),
    );

    // Into another application, #src no longer reaches its application: by a package or relative.
    const across = { from: SHIP, to: "apps/worker/src/ship-order.workflow.ts" };
    const imports = `import { Invoices } from "#src/billing/functions/invoices.function";
import { ordersTable } from "@repo/db/tables/orders.table";
import { RISK } from "./risk";
`;
    expect(importsAfterMove(SHIP, imports, across).text).toBe(
      `import { Invoices } from "../../api/src/billing/functions/invoices.function";
import { ordersTable } from "@repo/db/tables/orders.table";
import { RISK } from "../../api/src/orders/risk";
`,
    );
  });

  it("writes #src or @repo for a file moved into the application or the package of its importer", () => {
    const table = {
      from: "apps/api/src/orders/orders.table.ts",
      to: "packages/db/src/tables/orders.table.ts",
    };
    expect(
      importsAfterMove(
        "apps/api/src/orders/charge.ts",
        'import { ordersTable } from "#src/orders/orders.table";\n',
        table,
      ).text,
    ).toBe('import { ordersTable } from "@repo/db/tables/orders.table";\n');
    // Back where its importer is: #src again.
    const back = { from: table.to, to: table.from };
    expect(
      importsAfterMove(
        "apps/api/src/orders/charge.ts",
        'import { ordersTable } from "@repo/db/tables/orders.table";\n',
        back,
      ).text,
    ).toBe('import { ordersTable } from "#src/orders/orders.table";\n');
  });

  it("puts the imports back as they were with the same move the other way", () => {
    const module = `import { ShipOrderWorkflow } from "./ship-order.workflow";\n`;
    const there = importsAfterMove("apps/api/src/orders/orders.module.ts", module, MOVED).text;
    const back = { from: MOVED.to, to: MOVED.from };
    expect(importsAfterMove("apps/api/src/orders/orders.module.ts", there, back).text).toBe(module);

    const own = `import { RISK } from "./risk";\n`;
    const moved = importsAfterMove(SHIP, own, MOVED).text;
    expect(importsAfterMove(MOVED.to, moved, back).text).toBe(own);
  });

  it("gives the pattern a search finds the lines that may import it by", () => {
    const ship = new RegExp(importPattern(SHIP));
    for (const line of [
      'import { ShipOrderWorkflow } from "./ship-order.workflow";',
      "import type { ShipOrder } from '#src/orders/ship-order.workflow';",
      'const lazy = () => import("../orders/ship-order.workflow.ts");',
    ]) {
      expect(ship.test(line), line).toBe(true);
    }
    for (const line of [
      'import { other } from "./ship-order.workflow.helpers";',
      'import { mine } from "./my-ship-order.workflow";',
      'import { near } from "./ship-order";',
      // The dot is a dot, not any character.
      'import { odd } from "./ship-order-workflow";',
    ]) {
      expect(ship.test(line), line).toBe(false);
    }

    const styles = new RegExp(importPattern("apps/web/src/styles.css"));
    expect(styles.test('import "./styles.css";')).toBe(true);
    expect(styles.test('import "./styles";')).toBe(false);

    const index = new RegExp(importPattern("apps/api/src/billing/index.ts"));
    for (const line of ['export * from "./billing";', 'import "#src/billing/index";']) {
      expect(index.test(line), line).toBe(true);
    }
    expect(index.test('import { x } from "./other";')).toBe(false);
  });

  it("groups the searches of several files, each within the length a search takes (L15)", () => {
    const files = Array.from({ length: 40 }, (_, n) => `apps/api/src/orders/order-${n}.service.ts`);
    const patterns = importPatterns([...files, "apps/api/src/billing/index.ts"], 200);
    expect(patterns.length).toBeLessThan(20);
    expect(Math.max(...patterns.map((pattern) => pattern.length))).toBeLessThanOrEqual(200);
    const found = (line: string) => patterns.some((pattern) => new RegExp(pattern).test(line));
    for (const file of files) {
      expect(found(`import { x } from "./${file.slice("apps/api/src/".length, -3)}";`)).toBe(true);
    }
    expect(found('import { x } from "./billing";')).toBe(true);
    expect(found('import { x } from "./orders/order-99.service";')).toBe(false);
    expect(importPatterns([SHIP], 200)).toEqual([importPattern(SHIP)]);
    expect(importPatterns([], 200)).toEqual([]);
  });

  it("says which files a file imports, however it names them (K8)", () => {
    const targets = importTargets(
      "packages/db/src/schema.ts",
      [
        'import { z } from "zod";',
        'import { clock } from "#src/clock";',
        'export * from "./tables/chantiers.table";',
        'export * from "./tables/chantiers.table.ts";',
        'const lazy = () => import("./seeds");',
        'const said = "./tables/never.table";',
      ].join("\n"),
    );
    const imports = (file: string) => targets.some((target) => namesFile(target, file));
    expect(imports("packages/db/src/tables/chantiers.table.ts")).toBe(true);
    expect(imports("packages/db/src/clock.ts")).toBe(true);
    expect(imports("packages/db/src/seeds/index.ts")).toBe(true);
    expect(imports("packages/db/src/tables/never.table.ts")).toBe(false);
    expect(imports("packages/db/src/tables/chantiers.ts")).toBe(false);
    expect(new Set(targets).size).toBe(targets.length);
  });

  it("reads the imports of code only", () => {
    expect(readsImports(SHIP)).toBe(true);
    expect(readsImports("apps/web/src/main.tsx")).toBe(true);
    expect(readsImports("scripts/build.mjs")).toBe(true);
    expect(readsImports("apps/web/src/styles.css")).toBe(false);
    expect(readsImports("README.md")).toBe(false);
  });
});
