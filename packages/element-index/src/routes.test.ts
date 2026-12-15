import { describe, expect, it } from "vitest";

import { captures, indexProject, normalRoute, readFile, sameRoute } from "./index";

// Step 9 of the conception: a route with a parameter that takes the requests of another, which
// Express gives to the first route registered that matches.

const ORDERS = "apps/api/src/orders/orders.controller.ts";
const REPORTS = "apps/api/src/reports/reports.controller.ts";

const controller = (
  prefix: string,
  routes: string,
) => `import { Body, Controller, Get, Param, Post } from "@nestjs/common";

@Controller(${prefix})
export class OrdersController {
${routes}
}
`;

const route = (decorator: string, name: string) => `  ${decorator}
  async ${name}() {
    return null;
  }
`;

const routesOf = (problems: { code: string; severity: string; message: string; path: string }[]) =>
  problems
    .filter((problem) => problem.code.startsWith("route-"))
    .map(({ code, severity, message, path }) => ({ code, severity, message, path }));

describe("the routes of a controller", () => {
  it("are read in the order of its methods, joined to its own path", () => {
    const read = readFile(
      ORDERS,
      controller(
        '"orders"',
        [
          route('@Get(":id")', "one"),
          route("@Post()", "create"),
          route('@Get({ path: "/export/" })', "exported"),
          route("@Get(dynamic)", "skipped"),
        ].join("\n"),
      ),
    );
    expect(read.routes?.map(({ method, route, order }) => [method, route, order])).toEqual([
      ["GET", "/orders/:id", 0],
      ["POST", "/orders", 1],
      ["GET", "/orders/export", 2],
    ]);
    // An element file has none: only a controller says them.
    expect(readFile("apps/api/src/orders/orders.module.ts", "").routes).toBeUndefined();
    expect(normalRoute("/a/", "//b/")).toBe("/a/b");
  });

  it("captures another of the same length where each segment is the same or a parameter", () => {
    expect(captures("/orders/:id", "/orders/export")).toBe(true);
    expect(captures("/orders/:id", "/Orders/:order")).toBe(true);
    expect(captures("/orders/export", "/orders/:id")).toBe(false);
    expect(captures("/orders/:id", "/orders/:id/lines")).toBe(false);
    expect(captures("/orders/:id", "/parcels/export")).toBe(false);
    // Wildcards and optional parts read otherwise in Express 5: not said.
    expect(captures("/orders/*rest", "/orders/export")).toBe(false);
  });
});

describe("the same route", () => {
  it("is one whose parameters only have other names, or whose slashes are written otherwise (K12)", () => {
    expect(sameRoute("/sites/:id/bookings", "/sites/:siteId/bookings")).toBe(true);
    expect(sameRoute("/Orders/", "orders")).toBe(true);
    expect(sameRoute("/sites/:id/bookings", "/sites/export/bookings")).toBe(false);
    expect(sameRoute("/sites/export", "/sites/:id")).toBe(false);
    expect(sameRoute("/sites/:id", "/sites/:id/bookings")).toBe(false);
  });
});

describe("a route another takes", () => {
  it("is an error when the other is declared before it in its controller, and nothing after", () => {
    const before = indexProject([
      {
        path: ORDERS,
        text: controller(
          "",
          [route('@Get("/orders/:id")', "one"), route('@Get("/orders/export")', "exported")].join(
            "\n",
          ),
        ),
      },
    ]);
    expect(routesOf(before.problems)).toEqual([
      {
        code: "route-captured",
        severity: "error",
        path: ORDERS,
        message:
          "La route GET /orders/export ne reçoit jamais de requête : GET /orders/:id, déclarée avant elle dans ce contrôleur, les prend toutes. Déclarez GET /orders/export avant elle.",
      },
    ]);

    const after = indexProject([
      {
        path: ORDERS,
        text: controller(
          "",
          [route('@Get("/orders/export")', "exported"), route('@Get("/orders/:id")', "one")].join(
            "\n",
          ),
        ),
      },
    ]);
    expect(routesOf(after.problems)).toEqual([]);
  });

  it("is a warning when the other is in another controller, whose order the modules set", () => {
    const index = indexProject([
      { path: ORDERS, text: controller('"orders"', route('@Get(":id")', "one")) },
      { path: REPORTS, text: controller('"orders"', route('@Get("export")', "exported")) },
      // Another application has its own routes.
      {
        path: "apps/backoffice/src/orders.controller.ts",
        text: controller('"orders"', route('@Get("list")', "listed")),
      },
    ]);
    expect(routesOf(index.problems)).toEqual([
      expect.objectContaining({
        code: "route-may-be-captured",
        severity: "warning",
        path: REPORTS,
      }),
    ]);
  });

  it("asks another path for the same route twice, whatever its parameters are called (K12)", () => {
    const twice = indexProject([
      {
        path: ORDERS,
        text: controller(
          "",
          [
            route('@Post("/orders/:id/lines")', "add"),
            route('@Post("/orders/:orderId/lines")', "append"),
          ].join("\n"),
        ),
      },
    ]);
    expect(routesOf(twice.problems)).toEqual([
      {
        code: "route-captured",
        severity: "error",
        path: ORDERS,
        message:
          "La route POST /orders/:orderId/lines ne reçoit jamais de requête : POST /orders/:id/lines, déclarée avant elle dans ce contrôleur, est la même route, le nom d'un paramètre ne comptant pas. Donnez-lui un autre chemin.",
      },
    ]);
  });

  it("is said once for the same route in two controllers, and never for another method", () => {
    const twice = indexProject([
      { path: ORDERS, text: controller('"orders"', route('@Get(":id")', "one")) },
      { path: REPORTS, text: controller('"orders"', route('@Get(":order")', "other")) },
    ]);
    expect(routesOf(twice.problems)).toHaveLength(1);
    const posted = indexProject([
      {
        path: ORDERS,
        text: controller(
          '"orders"',
          [route('@Post(":id")', "one"), route('@Get("export")', "exported")].join("\n"),
        ),
      },
    ]);
    expect(routesOf(posted.problems)).toEqual([]);
  });
});
