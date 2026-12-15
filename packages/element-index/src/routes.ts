import type { SyntaxNode } from "@lezer/common";

import { classes, decoratorSettings, kindOfPath } from "./read-file";
import { said } from "./say";
import { argumentsOf, type Source } from "./syntax";
import type { Location, Problem } from "./types";

/** A controller file: the routes Nest registers, in the order of its methods. */
export const CONTROLLER_FILE = /\.controller\.ts$/;

/** The files the index reads: element files, modules, and controllers for their routes. */
export const isIndexSource = (path: string) =>
  kindOfPath(path) !== undefined || CONTROLLER_FILE.test(path);

const METHODS = ["Get", "Post", "Put", "Patch", "Delete", "All"] as const;

/** A route a controller declares, its path joined to the controller's, as Nest registers it. */
export interface IndexedRoute {
  /** The file of its controller. */
  path: string;
  at: Location;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "ALL";
  /** `/orders/:id`, its slashes made single, none at its end. */
  route: string;
  /** Its place among the routes of its file, from 0: Express takes the first that matches. */
  order: number;
}

/** `/orders/:id/`, `orders//:id` and `orders/:id` are the same route. */
export function normalRoute(...parts: string[]) {
  const segments = parts.flatMap((part) => part.split("/")).filter((segment) => segment !== "");
  return `/${segments.join("/")}`;
}

/** The path a decorator gives: a string, nothing, or `{ path }`; undefined when it is code. */
function pathOf(call: SyntaxNode, source: Source): string | undefined {
  const [first] = argumentsOf(call);
  if (!first) return "";
  const text = source.string(first);
  if (text !== undefined) return text;
  if (first.name === "ObjectExpression") {
    const path = source.properties(first).get("path");
    return path === undefined ? "" : source.string(path);
  }
  return undefined;
}

/**
 * The routes of the controllers of a file, in order: those whose paths are written as literals
 * (`@Get(":id")` under `@Controller("orders")`); one written as code is left out.
 */
export function readRoutes(path: string, source: Source): IndexedRoute[] {
  const routes: IndexedRoute[] = [];
  for (const declared of classes(source)) {
    const controller = decoratorSettings(declared.decorators, "Controller", source);
    if (!controller || !declared.body) continue;
    const prefix = pathOf(controller.call, source);
    if (prefix === undefined) continue;
    for (const member of declared.body.getChildren("MethodDeclaration")) {
      for (const decorator of member.getChildren("Decorator")) {
        const call = decorator.getChild("CallExpression");
        const callee = call?.firstChild;
        const name = callee?.name === "VariableName" ? source.of(callee) : undefined;
        if (!call || !METHODS.includes(name as (typeof METHODS)[number])) continue;
        const own = pathOf(call, source);
        if (own === undefined) continue;
        routes.push({
          path,
          at: source.at(member),
          method: name!.toUpperCase() as IndexedRoute["method"],
          route: normalRoute(prefix, own),
          order: routes.length,
        });
      }
    }
  }
  return routes;
}

/** A segment Express matches with anything: a parameter, `:id`. */
const isParameter = (segment: string) => segment.startsWith(":");

/**
 * Whether `first`, registered before, takes the requests of `second`: the same number of
 * segments, each the same text or a parameter of `first`, and `second` not a parameter where
 * `first` is not one. Express matches paths without case by default.
 */
export function captures(first: string, second: string) {
  const a = first.split("/");
  const b = second.split("/");
  if (a.length !== b.length) return false;
  if (a.some((segment) => /[*?{}()]/.test(segment)) || b.some((s) => /[*?{}()]/.test(s))) {
    // Wildcards and optional parts: Express 5 reads them otherwise; left to the developer.
    return false;
  }
  return a.every((segment, index) => {
    const other = b[index]!;
    if (isParameter(segment)) return true;
    return !isParameter(other) && segment.toLowerCase() === other.toLowerCase();
  });
}

/**
 * Whether two paths are one route for the server: each takes every request of the other, as their
 * parameters only have other names (`/sites/:id`, `/sites/:siteId`).
 */
export function sameRoute(one: string, other: string) {
  const [a, b] = [normalRoute(one), normalRoute(other)];
  return a === b || (captures(a, b) && captures(b, a));
}

const sameMethod = (a: IndexedRoute, b: IndexedRoute) =>
  a.method === b.method || a.method === "ALL";

/** The application of a file: `apps/api/…` is `api`. */
const applicationOf = (path: string) => /^apps\/([^/]+)\//.exec(path)?.[1];

/** A route as a sentence names it: « GET /orders/:id ». */
const nameOf = (route: IndexedRoute) => `${route.method} ${route.route}`;

/**
 * A route another one takes, which never gets a request (step 9 of the conception): an error when
 * the other is declared before it in the same controller, Express taking the first that matches;
 * a warning when it is in another controller, whose order the modules set. Said once, on the route
 * never reached.
 */
export function capturedRoutes(routes: readonly IndexedRoute[]): Problem[] {
  const problems: Problem[] = [];
  for (const route of routes) {
    const app = applicationOf(route.path);
    const takers = routes.filter(
      (other) =>
        other !== route &&
        applicationOf(other.path) === app &&
        sameMethod(other, route) &&
        captures(other.route, route.route),
    );
    const before = takers.find((other) => other.path === route.path && other.order < route.order);
    if (before) {
      // In the other order, the first of two same routes would still take everything.
      const same = sameRoute(before.route, route.route);
      problems.push({
        severity: "error",
        code: "route-captured",
        ...said(same ? "problem.routeTwice" : "problem.routeCaptured", {
          route: nameOf(route),
          other: nameOf(before),
        }),
        path: route.path,
        at: route.at,
      });
      continue;
    }
    const elsewhere = takers.find(
      (other) =>
        other.path !== route.path &&
        // Two routes that take each other's requests (the same route twice) are said once.
        !(captures(route.route, other.route) && other.path > route.path),
    );
    if (elsewhere) {
      problems.push({
        severity: "warning",
        code: "route-may-be-captured",
        ...said("problem.routeMaybeCaptured", {
          route: nameOf(route),
          other: nameOf(elsewhere),
          file: elsewhere.path.slice(elsewhere.path.lastIndexOf("/") + 1),
        }),
        path: route.path,
        at: route.at,
      });
    }
  }
  return problems;
}
