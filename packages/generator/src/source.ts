import type { Value } from "@repo/definition";

// The pieces of generated code are not indented: the formatter of the project does it, and a
// line of the user's code must not move, in case it is inside a template string.

// The blank line keeps it at the top when the formatter sorts the imports.
export const HEADER = (source: string) => `// Generated from ${source}: do not edit.\n`;

export const json = (value: unknown) => JSON.stringify(value);

const IDENTIFIER = /^[a-zA-Z_$][\w$]*$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isRef(value: unknown): value is { ref: string } {
  return isObject(value) && typeof value.ref === "string";
}

export function isExpr(value: unknown): value is { expr: string } {
  return isObject(value) && typeof value.expr === "string";
}

/** Whether a value holds an expression, however deep. */
export function containsExpr(value: unknown): boolean {
  if (isExpr(value)) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some(containsExpr);
  }
  return isObject(value) && !isRef(value) && Object.values(value).some(containsExpr);
}

function refSource(path: string, nullable: ReadonlySet<string>) {
  const [name, ...rest] = path.split(".") as [string, ...string[]];
  const access = (segment: string, index: number) => {
    const optional = index === 0 && nullable.has(name);
    if (/^\d/.test(segment)) {
      return `${optional ? "?." : ""}[${segment}]`;
    }
    return `${optional ? "?." : "."}${segment}`;
  };
  return name + rest.map(access).join("");
}

/** A value of the definition as TypeScript. `nullable`: the names that may hold null. */
export function valueSource(value: Value, nullable: ReadonlySet<string>): string {
  if (isRef(value)) {
    return refSource(value.ref, nullable);
  }
  if (isExpr(value)) {
    return value.expr;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => valueSource(item, nullable)).join(", ")}]`;
  }
  if (isObject(value)) {
    return objectSource(value as Record<string, Value>, nullable);
  }
  return json(value);
}

export function objectSource(object: Record<string, Value>, nullable: ReadonlySet<string>) {
  const entries = Object.entries(object).map(
    ([key, item]) => `${propertyName(key)}: ${valueSource(item, nullable)}`,
  );
  return `{ ${entries.join(", ")} }`;
}

export function propertyName(key: string) {
  return IDENTIFIER.test(key) ? key : json(key);
}

/** The `import` lines of a file, gathered while it is written. */
export class Imports {
  private readonly modules = new Map<string, Set<string>>();
  private readonly defaults = new Map<string, string>();

  /** Gives `name` back, to be used where it is needed. */
  add(module: string, name: string) {
    const names = this.modules.get(module) ?? new Set();
    names.add(name);
    this.modules.set(module, names);
    return name;
  }

  /** A default import. */
  addDefault(module: string, name: string) {
    this.defaults.set(module, name);
    return name;
  }

  toString() {
    return [
      ...[...this.modules].map(
        ([module, names]) => `import { ${[...names].join(", ")} } from ${json(module)};`,
      ),
      ...[...this.defaults].map(([module, name]) => `import ${name} from ${json(module)};`),
    ].join("\n");
  }
}
