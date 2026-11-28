import type { SyntaxNode } from "@lezer/common";

import { checkClass, checkDefinedRun } from "./checks";
import { argumentsOf, children, initializerOf, Source } from "./syntax";
import type {
  ElementKind,
  IndexedElement,
  IndexedEvent,
  IndexedFile,
  IndexedModule,
  IndexedTable,
  IndexedWorkflow,
  Problem,
} from "./types";
import {
  calleeOf,
  type ClassInfo,
  outlineOf,
  type StepMethod,
  triggerOf,
  walkOutline,
} from "./workflow";

/** What a file's suffix says it holds (ADR 0020). */
export function kindOfPath(path: string): ElementKind | "module" | undefined {
  const match = /\.(workflow|function|event|table|module)\.ts$/.exec(path);
  return match?.[1] as ElementKind | "module" | undefined;
}

/** The names a file imports: `{ orderCreatedEvent: "#src/orders/order-created.event" }`. */
export function importsOf(source: Source) {
  const imports: Record<string, string> = {};
  for (const declaration of source.top.getChildren("ImportDeclaration")) {
    const from = source.string(declaration.getChild("String"));
    if (from === undefined) continue;
    const group = declaration.getChild("ImportGroup");
    const names = [
      ...(group ? group.getChildren("VariableDefinition") : []),
      ...declaration.getChildren("VariableDefinition"),
    ];
    for (const name of names) imports[source.of(name)] = from;
  }
  return imports;
}

/** A top-level `export const x = …` or `const x = …`: its name and its value. */
function constants(source: Source) {
  const found: { name: string; value: SyntaxNode; node: SyntaxNode }[] = [];
  for (const node of children(source.top)) {
    const declaration =
      node.name === "ExportDeclaration"
        ? node.getChild("VariableDeclaration")
        : node.name === "VariableDeclaration"
          ? node
          : null;
    const name = declaration?.getChild("VariableDefinition");
    const value = declaration ? initializerOf(declaration) : null;
    if (declaration && name && value) found.push({ name: source.of(name), value, node });
  }
  return found;
}

/**
 * The classes of a file with the decorators before them. A decorator before `export class` is not
 * in the class for the parser: it stands on its own just before, and is joined to the next class.
 */
function classes(source: Source) {
  const found: {
    name?: string;
    decorators: SyntaxNode[];
    node: SyntaxNode;
    body: SyntaxNode | null;
  }[] = [];
  let pending: SyntaxNode[] = [];
  for (const node of children(source.top)) {
    const declaration =
      node.name === "ExportDeclaration"
        ? node.getChild("ClassDeclaration")
        : node.name === "ClassDeclaration"
          ? node
          : null;
    if (!declaration) {
      pending = [];
      continue;
    }
    const decorators = [...pending, ...declaration.getChildren("Decorator")];
    const name = declaration.getChild("VariableDefinition");
    const body = declaration.getChild("ClassBody");
    if (!name && !body) {
      // Only decorators: they belong to the class that follows.
      pending = decorators;
      continue;
    }
    pending = [];
    found.push({ ...(name ? { name: source.of(name) } : {}), decorators, node: declaration, body });
  }
  return found;
}

/** `@Name({ … })`: the settings of the decorator called `name`, if the class has it. */
function decoratorSettings(decorators: SyntaxNode[], name: string, source: Source) {
  for (const decorator of decorators) {
    const call = decorator.getChild("CallExpression");
    const callee = call?.firstChild;
    if (call && callee?.name === "VariableName" && source.of(callee) === name) {
      return { settings: source.properties(argumentsOf(call)[0]), node: decorator, call };
    }
  }
  return undefined;
}

/**
 * The steps written as methods of a class, and the fields its constructor injects with their type
 * (ADR 0023): `private readonly invoices: Invoices`, imported from where it says.
 */
function classInfoOf(
  body: SyntaxNode | null,
  source: Source,
  imports: Record<string, string>,
): ClassInfo {
  const steps = new Map<string, StepMethod>();
  const methods = new Map<string, SyntaxNode>();
  const fields = new Map<string, { local: string; from?: string }>();
  for (const method of body?.getChildren("MethodDeclaration") ?? []) {
    const nameNode = method.getChild("PropertyDefinition");
    if (!nameNode) continue;
    const name = source.of(nameNode);
    if (name === "constructor") {
      let injected = false;
      for (const parameter of children(method.getChild("ParamList") ?? method)) {
        if (parameter.name === "Privacy" || parameter.name === "readonly") injected = true;
        if (parameter.name !== "VariableDefinition") continue;
        const type =
          parameter.nextSibling?.name === "TypeAnnotation"
            ? parameter.nextSibling.getChild("TypeName")
            : null;
        if (injected && type) {
          const local = source.of(type);
          fields.set(source.of(parameter), {
            local,
            ...(imports[local] === undefined ? {} : { from: imports[local] }),
          });
        }
        injected = false;
      }
      continue;
    }
    methods.set(name, method);
    const step = decoratorSettings(method.getChildren("Decorator"), "Step", source);
    if (step && method.getChild("static") === null) {
      steps.set(name, {
        name,
        node: method,
        decorator: step.call,
        settings: step.settings,
        body: method.getChild("Block"),
      });
    }
  }
  return { steps, fields, methods };
}

/** The method `run` of a class. */
function runMethod(body: SyntaxNode | null, source: Source) {
  return body?.getChildren("MethodDeclaration").find((method) => {
    const name = method.getChild("PropertyDefinition");
    return name !== null && source.of(name) === "run";
  });
}

/** A workflow from its settings (a decorator's, or those of `defineWorkflow`) and its `run`. */
function workflowFrom(
  found: {
    settings: Map<string, SyntaxNode>;
    at: SyntaxNode;
    settingsAt: SyntaxNode;
    declaredAs?: string;
    run?: SyntaxNode;
    klass?: ClassInfo;
  },
  path: string,
  source: Source,
  imports: Record<string, string>,
  problems: Problem[],
): IndexedWorkflow {
  const { settings } = found;
  const slug = source.string(settings.get("slug"));
  if (slug === undefined) {
    problems.push({
      severity: "error",
      code: "slug-not-literal",
      message:
        "Le slug d'un workflow s'écrit tel quel, entre guillemets : l'outil ne le lit pas autrement.",
      path,
      at: source.at(found.settingsAt),
    });
  }
  const version = source.literal(settings.get("version"));
  const outline = found.run ? outlineOf(found.run, source, found.klass, imports) : [];
  const emits = new Set<string>();
  const waits = new Set<string>();
  walkOutline(outline, (node) => {
    if (node.kind === "emit" && node.event) emits.add(node.event);
    if (node.kind === "step") for (const event of node.emits ?? []) emits.add(event);
    if (node.kind === "wait" && node.event) waits.add(node.event);
  });
  const name = source.string(settings.get("name"));
  const description = source.cooked(settings.get("description"));
  const rollback = source.literal(settings.get("rollbackOnFailure"));
  const rollbackOnFailure = typeof rollback === "boolean" ? rollback : undefined;
  // What is there, but not as the literal the reader reads.
  const asCode = Object.fromEntries(
    (
      [
        ["name", name],
        ["description", description],
        ["rollbackOnFailure", rollbackOnFailure],
      ] as const
    ).flatMap(([setting, read]) => {
      const node = settings.get(setting);
      return node && read === undefined ? [[setting, source.of(node).trim()]] : [];
    }),
  );
  return {
    kind: "workflow",
    path,
    // From its decorator (or its declaration) to the end of its class.
    at: source.at(found.at, found.settingsAt),
    ...(found.declaredAs ? { declaredAs: found.declaredAs } : {}),
    ...(slug === undefined ? {} : { slug }),
    ...(name === undefined ? {} : { name }),
    version: typeof version === "number" ? version : 1,
    trigger: triggerOf(settings, source, imports),
    ...(description === undefined ? {} : { description }),
    ...(rollbackOnFailure === undefined ? {} : { rollbackOnFailure }),
    ...(Object.keys(asCode).length > 0 ? { asCode } : {}),
    declared: {
      emits: source.strings(settings.get("emits")),
      waits: source.strings(settings.get("waits")),
    },
    emits: [...emits],
    waits: [...waits],
    outline,
  };
}

/**
 * A workflow of a file, with the syntax the reader read it from: what the writer edits. Nodes of
 * the tree it was read in.
 */
export interface WorkflowIn {
  indexed: IndexedWorkflow;
  /** Its function `run`: the method of its class, or the `run` `defineWorkflow` is given. */
  run?: SyntaxNode;
  /** The body of its class; none for `defineWorkflow`. */
  body?: SyntaxNode;
  /** What the reader knows of its class: empty for `defineWorkflow`. */
  klass: ClassInfo;
  /** Where its settings are: its decorator, or the object `defineWorkflow` is given. */
  settingsAt: SyntaxNode;
}

const NO_CLASS = (): ClassInfo => ({ steps: new Map(), fields: new Map(), methods: new Map() });

/**
 * The classes `@Workflow({ … })` of a file, and its `defineWorkflow({ … })`. What is wrong with
 * them is checked only when `checked` is given, and goes in its problems.
 */
export function workflowsIn(
  path: string,
  source: Source,
  checked?: { imports: Record<string, string>; problems: Problem[] },
): WorkflowIn[] {
  const imports = checked?.imports ?? importsOf(source);
  const problems = checked?.problems ?? [];
  const workflows: WorkflowIn[] = [];
  for (const declared of classes(source)) {
    const decorator = decoratorSettings(declared.decorators, "Workflow", source);
    if (!decorator) continue;
    const run = runMethod(declared.body, source);
    const klass = classInfoOf(declared.body, source, imports);
    if (checked) {
      checkClass(declared.name ?? "Cette classe", declared.body, run, {
        path,
        source,
        imports,
        klass,
        problems,
      });
    }
    const indexed = workflowFrom(
      {
        settings: decorator.settings,
        at: declared.node,
        settingsAt: decorator.node,
        ...(declared.name ? { declaredAs: declared.name } : {}),
        ...(run ? { run } : {}),
        klass,
      },
      path,
      source,
      imports,
      problems,
    );
    workflows.push({
      indexed,
      ...(run ? { run } : {}),
      ...(declared.body ? { body: declared.body } : {}),
      klass,
      settingsAt: decorator.node,
    });
  }
  for (const { name, value, node } of constants(source)) {
    if (
      value.name !== "CallExpression" ||
      source.path(calleeOf(value))?.join(".") !== "defineWorkflow"
    )
      continue;
    const object = argumentsOf(value)[0];
    const settings = source.properties(object);
    // `run: async (_ctx, input) => { … }`, or the method `async run(_ctx, input) { … }`: the
    // engine gives its context first, which plain code leaves unused.
    const given = settings.get("run");
    const run = (given?.name === "ParamList" ? given.parent : given) ?? undefined;
    if (run && checked) {
      checkDefinedRun(run, { path, source, imports, klass: NO_CLASS(), problems });
    }
    const indexed = workflowFrom(
      {
        settings,
        at: node,
        settingsAt: object ?? value,
        declaredAs: name,
        ...(run ? { run } : {}),
      },
      path,
      source,
      imports,
      problems,
    );
    workflows.push({
      indexed,
      ...(run ? { run } : {}),
      klass: NO_CLASS(),
      settingsAt: object ?? value,
    });
  }
  return workflows;
}

/** The workflows of a `.workflow.ts` file, checked; a warning when it declares none. */
function readWorkflows(
  path: string,
  source: Source,
  imports: Record<string, string>,
  problems: Problem[],
) {
  const workflows = workflowsIn(path, source, { imports, problems }).map(
    (workflow) => workflow.indexed,
  );
  if (workflows.length === 0) {
    problems.push({
      severity: "warning",
      code: "no-workflow",
      message:
        "Ce fichier .workflow.ts ne déclare aucun workflow : ni classe @Workflow, ni defineWorkflow.",
      path,
    });
  }
  return workflows;
}

/** `defineEvent("order.created", z.object({ … }), { description })`. */
function readEvents(path: string, source: Source, problems: Problem[]) {
  const events: IndexedEvent[] = [];
  for (const { name, value, node } of constants(source)) {
    if (
      value.name !== "CallExpression" ||
      source.path(calleeOf(value))?.join(".") !== "defineEvent"
    )
      continue;
    const [id, schema, options] = argumentsOf(value);
    const eventName = source.string(id);
    if (eventName === undefined) {
      problems.push({
        severity: "error",
        code: "event-name-not-literal",
        message:
          "Le nom d'un événement s'écrit tel quel, entre guillemets : l'outil ne le lit pas autrement.",
        path,
        at: source.at(value),
      });
    }
    const shape = schema?.name === "CallExpression" ? argumentsOf(schema)[0] : undefined;
    const description = source.string(source.properties(options).get("description"));
    events.push({
      kind: "event",
      path,
      at: source.at(node),
      declaredAs: name,
      ...(eventName === undefined ? {} : { name: eventName }),
      ...(description === undefined ? {} : { description }),
      fields: [...source.properties(shape).keys()],
    });
  }
  if (events.length === 0) {
    problems.push({
      severity: "warning",
      code: "no-event",
      message: "Ce fichier .event.ts ne déclare aucun événement (defineEvent).",
      path,
    });
  }
  return events;
}

/** The function a column starts from: `uuid().primaryKey()` is a `uuid`. */
function columnType(node: SyntaxNode, source: Source): string {
  let head: SyntaxNode | null = node;
  while (head && (head.name === "CallExpression" || head.name === "MemberExpression")) {
    head = head.firstChild;
  }
  return head?.name === "VariableName" ? source.of(head) : "inconnu";
}

/** `snakeCase.table("orders", { … })`, or `pgTable("orders", { … })`. */
function readTables(path: string, source: Source, problems: Problem[]) {
  const tables: IndexedTable[] = [];
  for (const { name, value, node } of constants(source)) {
    if (value.name !== "CallExpression") continue;
    const callee = source.path(calleeOf(value));
    if (!callee || (callee.at(-1) !== "table" && callee.join(".") !== "pgTable")) continue;
    const [id, shape] = argumentsOf(value);
    const tableName = source.string(id);
    tables.push({
      kind: "table",
      path,
      at: source.at(node),
      declaredAs: name,
      ...(tableName === undefined ? {} : { name: tableName }),
      columns: [...source.properties(shape)].map(([column, definition]) => ({
        name: column,
        type: columnType(definition, source),
        at: source.at(definition),
      })),
    });
  }
  if (tables.length === 0) {
    problems.push({
      severity: "warning",
      code: "no-table",
      message: "Ce fichier .table.ts ne déclare aucune table.",
      path,
    });
  }
  return tables;
}

/** `@WorkflowFunction({ slug, name })` classes: their steps written as methods checked too. */
function readFunctions(
  path: string,
  source: Source,
  imports: Record<string, string>,
  problems: Problem[],
) {
  return classes(source).flatMap((declared) => {
    const decorator = decoratorSettings(declared.decorators, "WorkflowFunction", source);
    if (!decorator) return [];
    checkClass(declared.name ?? "Cette fonction", declared.body, undefined, {
      path,
      source,
      imports,
      klass: classInfoOf(declared.body, source, imports),
      problems,
    });
    const slug = source.string(decorator.settings.get("slug"));
    const name = source.string(decorator.settings.get("name"));
    return [
      {
        kind: "function" as const,
        path,
        at: source.at(declared.node),
        ...(declared.name ? { declaredAs: declared.name } : {}),
        ...(slug === undefined ? {} : { slug }),
        ...(name === undefined ? {} : { name }),
      },
    ];
  });
}

/** `@Module({ providers: [A, B] })`: the classes it registers. */
function readModules(
  path: string,
  source: Source,
  imports: Record<string, string>,
): IndexedModule[] {
  return classes(source).flatMap((declared) => {
    const decorator = decoratorSettings(declared.decorators, "Module", source);
    if (!decorator) return [];
    const providers = decorator.settings.get("providers");
    const names =
      providers?.name === "ArrayExpression"
        ? children(providers)
            .filter((item) => item.name === "VariableName")
            .map((item) => source.of(item))
        : [];
    return [
      {
        path,
        at: source.at(declared.node),
        ...(declared.name ? { declaredAs: declared.name } : {}),
        providers: names.map((local) => ({
          local,
          ...(imports[local] === undefined ? {} : { from: imports[local] }),
        })),
      },
    ];
  });
}

/** Reads one file: the elements its suffix announces, its NestJS modules, its imports. */
export function readFile(path: string, text: string): IndexedFile {
  const kind = kindOfPath(path);
  const problems: Problem[] = [];
  if (kind === undefined) return { path, elements: [], modules: [], imports: {}, problems };
  const source = new Source(text);
  const imports = importsOf(source);
  let elements: IndexedElement[] = [];
  switch (kind) {
    case "workflow":
      elements = readWorkflows(path, source, imports, problems);
      break;
    case "event":
      elements = readEvents(path, source, problems);
      break;
    case "table":
      elements = readTables(path, source, problems);
      break;
    case "function":
      elements = readFunctions(path, source, imports, problems);
      break;
    default:
      break;
  }
  return { path, elements, modules: readModules(path, source, imports), imports, problems };
}
