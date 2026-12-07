import type { Location, OutlineNode } from "@repo/element-index";

/**
 * The innermost part of an outline on a line of its file: the one a drawer opens for. A step
 * written as a method is there too, on the lines of its method. Code is no part: it has no drawer.
 */
export function partAtLine(nodes: readonly OutlineNode[], line: number): OutlineNode | undefined {
  const holds = (at: Location) => at.line <= line && line <= at.endLine;
  let found: OutlineNode | undefined;
  const visit = (node: OutlineNode) => {
    // Visited after their part, the parts inside it win.
    if (
      node.kind !== "code" &&
      (holds(node.at) || (node.kind === "step" && node.method !== undefined && holds(node.method)))
    ) {
      found = node;
    }
    switch (node.kind) {
      case "group":
      case "for":
        node.body.forEach(visit);
        break;
      case "try":
        [...node.try, ...node.catch, ...node.finally].forEach(visit);
        break;
      case "if":
        [...node.checks, ...node.whenTrue, ...node.whenFalse].forEach(visit);
        break;
      default:
        break;
    }
  };
  nodes.forEach(visit);
  return found;
}
