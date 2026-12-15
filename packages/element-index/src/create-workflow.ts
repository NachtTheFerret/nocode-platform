import type { SyntaxNode } from "@lezer/common";

import { applyChanges } from "./edit";
import { ensureValue, syncImports } from "./edit-imports";
import {
  addToModule,
  aliasOf,
  APP_SOURCE,
  camel,
  edited,
  imported,
  listOf,
  moduleIn,
  pascal,
} from "./edit-module";
import { quoted, Refusal, refuse, Writer } from "./edit-writer";
import { resolveImport } from "./places";
import { classes, importsOf } from "./read-file";
import { children } from "./syntax";

// A new workflow, written where the project's conventions want it (V3-nouvel-element, lot 8 of
// the big test): its file, its class in the providers of its module, and, for an HTTP trigger, its
// route in the controller of that module, created and listed when the module has none. In a
// generated app `route` only describes the workflow to the admin API: the controller serves it.

/** The methods the route of a new workflow answers. */
export const NEW_ROUTE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type NewRouteMethod = (typeof NEW_ROUTE_METHODS)[number];

/**
 * The codes the route of a new workflow may answer. Nest answers 201 to a POST and 200 to the
 * others: an action (« terminer », « valider ») answered 201 Created, with no way to change it in
 * the form (test of 2026-12-13, J41).
 */
export const NEW_ROUTE_STATUSES = [200, 201, 202, 204] as const;
export type NewRouteStatus = (typeof NEW_ROUTE_STATUSES)[number];

/** What Nest answers a route of `method` with, unless `@HttpCode` says otherwise. */
export const defaultStatusOf = (method: NewRouteMethod): NewRouteStatus =>
  method === "POST" ? 201 : 200;

/** What starts a new workflow: a request, or an event of its application. */
export type NewTrigger =
  | {
      type: "http";
      method: NewRouteMethod;
      path: string;
      /** The code its route answers; Nest's own (`defaultStatusOf`) without one. */
      status?: NewRouteStatus;
    }
  | {
      type: "event";
      /** The event: its name, the variable that holds it and the file that exports it. */
      event: { name: string; variable: string; path: string };
    };

export interface NewWorkflow {
  /** The folder its file goes in: `apps/<application>/src/…`. */
  folder: string;
  slug: string;
  name: string;
  trigger: NewTrigger;
}

/** A file the creation writes: added, or changed. */
export interface WrittenFile {
  path: string;
  text: string;
  added: boolean;
}

export type Creation = { files: WrittenFile[] } | { refused: string };

/** The controller that serves the route of a new HTTP workflow. */
export interface ControllerPlace {
  path: string;
  className: string;
  /** Whether the module lists it already; otherwise it is created and listed. */
  listed: boolean;
}

/** As the engine wants a slug: `notify-carrier`. */
const SLUG = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/;
const DECORATOR = "#src/workflows/workflow.decorator";
const WORKFLOWS = "#src/workflows/workflows.module";
const NEST = "@nestjs/common";
/** The methods whose input comes in the body; the others take it from the query. */
const WITH_BODY = new Set<NewRouteMethod>(["POST", "PUT", "PATCH"]);

/** A parameter of a path, as Nest and the engine write it: `:id`, alone between two `/`. */
const PARAMETER = /^:[A-Za-z_]\w*$/;

/** Whether a text is written as the engine wants a slug. */
export const isSlug = (text: string) => SLUG.test(text);

/** The parameters of a route's path, in their order: `/orders/:id/lines/:line` gives `id`, `line`. */
export function pathParametersOf(path: string) {
  return path
    .split("/")
    .filter((segment) => PARAMETER.test(segment))
    .map((segment) => segment.slice(1));
}

/** The slug a name suggests: `Prévenir le transporteur` gives `prevenir-le-transporteur`. */
export function slugOf(name: string) {
  return name
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replace(/^[-0-9]+/, "")
    .replace(/-+$/, "");
}

/** The names the file of a new workflow declares. */
export function namesOf(slug: string) {
  return {
    className: `${pascal(slug)}Workflow`,
    input: `${camel(slug)}Input`,
    method: camel(slug),
  };
}

/** The file of a new workflow. */
export const workflowPathOf = (workflow: Pick<NewWorkflow, "folder" | "slug">) =>
  `${workflow.folder}/${workflow.slug}.workflow.ts`;

/** Why a new workflow cannot be written as given, or nothing. */
export function checkNewWorkflow(workflow: NewWorkflow): string | undefined {
  if (!APP_SOURCE.test(`${workflow.folder}/`)) {
    return "Un workflow se crée dans le dossier src d'une application (apps/<application>/src).";
  }
  const name = workflow.name.trim();
  if (name === "") return "Le nom est vide.";
  if (/[\n\r]/.test(name)) return "Le nom tient sur une ligne.";
  if (!isSlug(workflow.slug)) {
    return "Le slug s'écrit en minuscules, chiffres et tirets, sans tiret au bout : notify-carrier.";
  }
  if (workflow.trigger.type === "http") {
    const { method, path, status } = workflow.trigger;
    if (!(NEW_ROUTE_METHODS as readonly string[]).includes(method)) {
      return `La méthode ${method} n'est pas une de ${NEW_ROUTE_METHODS.join(", ")}.`;
    }
    if (status !== undefined && !(NEW_ROUTE_STATUSES as readonly number[]).includes(status)) {
      return `Le code ${status} n'est pas un de ${NEW_ROUTE_STATUSES.join(", ")}.`;
    }
    if (!path.startsWith("/")) return "Le chemin commence par / : /notify-carrier.";
    const segments = path.split("/");
    if (segments.some((segment) => segment.includes(":") && !PARAMETER.test(segment))) {
      return "Un paramètre de chemin s'écrit :nom, seul entre deux / : /chantiers/:id/terminer.";
    }
    const parameters = pathParametersOf(path);
    const twice = parameters.find((name, at) => parameters.indexOf(name) !== at);
    if (twice !== undefined) return `Le paramètre :${twice} est deux fois dans le chemin.`;
    const plain = segments.filter((segment) => !PARAMETER.test(segment)).join("/");
    if (!/^[\w\-.~/]*$/.test(plain)) {
      return "Le chemin ne prend que des lettres sans accent, des chiffres, des tirets, des points, ~ et /.";
    }
  } else if (
    APP_SOURCE.exec(workflow.trigger.event.path)?.[1] !==
    APP_SOURCE.exec(`${workflow.folder}/`)?.[1]
  ) {
    return `L'événement ${workflow.trigger.event.name} est d'une autre application.`;
  }
  return undefined;
}

/** The text of a new workflow: its settings, and a `run` with nothing in it yet. */
function workflowSource(workflow: NewWorkflow) {
  const { className, input } = namesOf(workflow.slug);
  const settings = [`slug: ${quoted(workflow.slug)}`, `name: ${quoted(workflow.name.trim())}`];
  const imports: string[] = [];
  const declarations: string[] = [];
  if (workflow.trigger.type === "http") {
    const { method, path } = workflow.trigger;
    imports.push(
      'import { z } from "zod";',
      "",
      `import { Workflow, type WorkflowRun } from ${quoted(DECORATOR)};`,
    );
    // Exported: the controller validates the request with it. A parameter of the path is a text
    // field of it, as the path gives it: its type is changed in the fields of the input.
    const fields = pathParametersOf(path).map((name) => `${name}: z.string()`);
    declarations.push(
      `export const ${input} = z.object(${fields.length > 0 ? `{ ${fields.join(", ")} }` : "{}"});`,
      `type Input = z.output<typeof ${input}>;`,
    );
    settings.push(
      'trigger: { type: "http" }',
      `route: { method: ${quoted(method)}, path: ${quoted(path)} }`,
      `input: ${input}`,
    );
  } else {
    const { variable, path } = workflow.trigger.event;
    const event = aliasOf(path)!;
    const own: [string, string][] = [
      [event, `import { ${variable} } from ${quoted(event)};`],
      [DECORATOR, `import { Workflow, type WorkflowRun } from ${quoted(DECORATOR)};`],
    ];
    imports.push(
      'import type { z } from "zod";',
      "",
      // In the order of their modules, as the other imports of the project.
      ...own.toSorted(([a], [b]) => a.localeCompare(b)).map(([, line]) => line),
    );
    declarations.push(`type Input = z.output<typeof ${variable}.schema>;`);
    settings.push(
      `trigger: { type: "event", event: ${variable}.name }`,
      `input: ${variable}.schema`,
    );
  }
  return [
    ...imports,
    "",
    ...declarations,
    "",
    "@Workflow({",
    ...settings.map((setting) => `  ${setting},`),
    "})",
    // `run` takes its input once a step reads it: an unused parameter fails the lint of the app.
    `export class ${className} implements WorkflowRun<Input> {`,
    "  async run() {}",
    "}",
    "",
  ].join("\n");
}

/** Where the module's own controller goes when it has none: `orders.module.ts` gives `orders.controller.ts`. */
function ownController(modulePath: string, moduleClass: string | undefined) {
  const base = modulePath.replace(/\.module\.ts$/, "");
  const name = moduleClass?.replace(/Module$/, "") || pascal(base.slice(base.lastIndexOf("/") + 1));
  return { path: `${base}.controller.ts`, className: `${name}Controller` };
}

/**
 * The controller of a module that serves the route of a new workflow: the one named as the module
 * among those it lists, or its first; one to create when it lists none.
 */
export function controllerOf(module: {
  path: string;
  text: string;
}): ControllerPlace | { refused: string } {
  try {
    const writer = new Writer(module.path, module.text);
    const read = moduleIn(writer);
    const imports = importsOf(writer.source);
    const own = ownController(module.path, read.className);
    const listed = listOf(writer, read.settings.get("controllers"), "controllers").map((name) => {
      const from = imports[name];
      const file = from === undefined ? undefined : resolveImport(module.path, from);
      return { name, path: file === undefined ? undefined : `${file}.ts` };
    });
    const chosen = listed.find((controller) => controller.path === own.path) ?? listed[0];
    if (!chosen) return { ...own, listed: false };
    if (chosen.path === undefined) {
      return {
        refused: `Le contrôleur ${chosen.name} n'est pas importé d'un fichier du projet : ajoutez la route dans la vue Code.`,
      };
    }
    return { path: chosen.path, className: chosen.name, listed: true };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/** One level of indentation in a file: that of its first indented line, two spaces else. */
function unitOf(text: string) {
  const indent = /^([ \t]+)\S/m.exec(text)?.[1];
  return indent !== undefined && indent.length <= 8 ? indent : "  ";
}

/** The text of a new controller that serves the route of `workflow`. */
function controllerSource(
  place: ControllerPlace,
  modulePath: string,
  workflow: NewWorkflow,
  documented: boolean,
) {
  const tag = /^apps\/[^/]+\/src\/(.+)\/[^/]+$/.exec(modulePath)?.[1];
  const writer = new Writer(
    place.path,
    [
      ...(tag === undefined ? [] : [`@ApiTags(${quoted(tag)})`]),
      "@Controller()",
      `export class ${place.className} {`,
      "  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}",
      "}",
      "",
    ].join("\n"),
  );
  routeIn(writer, place, workflow, documented);
  const text = applyChanges(writer.text, writer.changes);
  const swagger = [
    ...(tag === undefined ? [] : ["ApiTags"]),
    ...(documented ? ["ApiOperation"] : []),
  ];
  const imports = [
    `import { ${[...new Set(["Controller", "Inject", ...nestNames(workflow)])].toSorted().join(", ")} } from ${quoted(NEST)};`,
    ...(swagger.length === 0
      ? []
      : [`import { ${swagger.toSorted().join(", ")} } from "@nestjs/swagger";`]),
    'import { z } from "zod";',
    "",
    // The project's in the order of their modules.
    ...[
      [
        aliasOf(workflowPathOf(workflow))!,
        `${namesOf(workflow.slug).input}, ${namesOf(workflow.slug).className}`,
      ],
      [WORKFLOWS, "Workflows"],
      ...(documented ? [[DECORATOR, "operationOf"]] : []),
    ]
      .toSorted(([a], [b]) => a!.localeCompare(b!))
      .map(([from, names]) => `import { ${names} } from ${quoted(from!)};`),
  ];
  return `${imports.join("\n")}\n\n${text}`;
}

/** The path of the decorator of the workflows of an API, beside the folder of its app. */
export const decoratorPathOf = (folder: string) =>
  `${/^apps\/[^/]+\/src/.exec(folder)?.[0] ?? "apps/api/src"}/workflows/workflow.decorator.ts`;

/**
 * Whether the decorator of the workflows of a project serves `operationOf`, which a route reads
 * its name and its documentation from: a project generated before it does not.
 */
export const servesOperations = (decoratorText: string) =>
  /export\s+(?:function|const)\s+operationOf\b/.test(decoratorText);

/** The decorators of `@nestjs/common` a route of `workflow` needs. */
function nestNames(workflow: NewWorkflow) {
  if (workflow.trigger.type !== "http") return [];
  const { method, path } = workflow.trigger;
  return [
    method[0] + method.slice(1).toLowerCase(),
    WITH_BODY.has(method) ? "Body" : "Query",
    ...(pathParametersOf(path).length > 0 ? ["Param"] : []),
    ...(httpCodeOf(workflow.trigger) === undefined ? [] : ["HttpCode"]),
  ];
}

/** The code the route of `trigger` is written to answer: none when it is Nest's own. */
function httpCodeOf(trigger: NewTrigger) {
  if (trigger.type !== "http" || trigger.status === undefined) return undefined;
  return trigger.status === defaultStatusOf(trigger.method) ? undefined : trigger.status;
}

/**
 * The route of `workflow` at the end of the class of a controller, which receives `Workflows` in
 * its constructor, one made when it has none: whether it was made. Its imports are not written:
 * the caller writes them.
 */
function routeIn(
  writer: Writer,
  place: ControllerPlace,
  workflow: NewWorkflow,
  documented: boolean,
): boolean {
  if (workflow.trigger.type !== "http") return false;
  const { method, path } = workflow.trigger;
  const { className, input, method: handler } = namesOf(workflow.slug);
  const controller = classes(writer.source).find((declared) => declared.name === place.className);
  const body = controller?.body;
  if (!body) return refuse(`Le fichier ${place.path} n'a pas de classe ${place.className}.`);
  const members = children(body);
  const nameOf = (member: SyntaxNode) => {
    const name = member.getChild("PropertyDefinition");
    return name ? writer.source.of(name) : undefined;
  };
  if (members.some((member) => nameOf(member) === handler)) {
    refuse(`Le contrôleur ${place.className} a déjà une méthode ${handler}.`);
  }
  const unit = unitOf(writer.text);
  // `Workflows` as the constructor receives it: `this.workflows`.
  const constructor = members.find((member) => nameOf(member) === "constructor");
  let field = "workflows";
  const made = `${unit}constructor(@Inject(Workflows) private readonly workflows: Workflows) {}`;
  if (constructor) {
    const typed = constructor
      .getChild("ParamList")
      ?.getChildren("VariableDefinition")
      .find((name) => {
        const type = name.nextSibling;
        return (
          type?.name === "TypeAnnotation" &&
          writer.source.of(type).replace(/^:\s*/, "") === "Workflows"
        );
      });
    if (!typed) {
      refuse(
        `Le constructeur de ${place.className} ne reçoit pas Workflows : ajoutez la route dans la vue Code.`,
      );
    }
    field = writer.source.of(typed);
  } else if (members.length > 0) {
    // First in the class, as Nest writes it.
    const open = body.firstChild!;
    writer.change(open.to, open.to, `\n${made}\n`);
  }
  const from = WITH_BODY.has(method) ? "Body" : "Query";
  const value = from === "Body" ? "body" : "query";
  const parameters = pathParametersOf(path);
  const code = httpCodeOf(workflow.trigger);
  const decorators = [
    // Its name and its documentation, read in the decorator of the workflow when the app starts:
    // what the editor writes there reaches the OpenAPI of the route.
    ...(documented ? [`@ApiOperation(operationOf(${className}))`] : []),
    `@${method[0]}${method.slice(1).toLowerCase()}(${quoted(path)})`,
    ...(code === undefined ? [] : [`@HttpCode(${code})`]),
  ];
  let route: string[];
  if (parameters.length === 0) {
    route = [
      ...decorators,
      `async ${handler}(@${from}({ schema: ${input} }) ${value}: z.output<typeof ${input}>) {`,
      `${unit}return this.${field}.run(${className}, ${value});`,
      "}",
    ];
  } else {
    // The path gives its parameters, the body or the query the rest of the input: both are
    // derived from the input, so a field added to it later reaches the route without a change.
    // From its fields alone, as zod cuts no object that has a rule of its own (« Contrainte sur
    // l'ensemble »): the app would not start. `Workflows.run` checks the whole, rules included.
    const fields = `z.object(${input}.shape)`;
    const picked = `{ ${parameters.map((name) => `${name}: true`).join(", ")} }`;
    const names = parameters.map((name) => quoted(name)).join(" | ");
    const output = `z.output<typeof ${input}>`;
    route = [
      ...decorators,
      `async ${handler}(`,
      `${unit}@Param({ schema: ${fields}.pick(${picked}) }) params: Pick<${output}, ${names}>,`,
      `${unit}@${from}({ schema: ${fields}.omit(${picked}) }) ${value}: Omit<${output}, ${names}>,`,
      ") {",
      `${unit}return this.${field}.run(${className}, { ...${value}, ...params });`,
      "}",
    ];
  }
  route = route.map((line) => `${unit}${line}`);
  // After the last member, a blank line between; in an empty class, after the constructor made.
  const close = body.lastChild!;
  const at = writer.text.slice(0, close.from).trimEnd().length;
  const lines = members.length > 0 ? ["", "", ...route] : ["", made, "", ...route];
  writer.change(at, close.from, `${lines.join("\n")}\n`);
  return !constructor;
}

/**
 * Writes a new workflow: its file, its class in the providers of `module`, and, for an HTTP
 * trigger, its route in `controller` (as {@link controllerOf} chose it, with its text, none when
 * the file does not exist). The files are not formatted: the API formats what it saves.
 * `documented`: the project's `workflow.decorator.ts` serves `operationOf` (see
 * {@link servesOperations}), and the route reads its name and documentation there; a project made
 * before it gets none, as before, rather than an import that does not exist.
 */
export function createWorkflow(
  workflow: NewWorkflow,
  module: { path: string; text: string },
  controller?: ControllerPlace & { text: string | undefined },
  { documented = false }: { documented?: boolean } = {},
): Creation {
  const refusal = checkNewWorkflow(workflow);
  if (refusal) return { refused: refusal };
  try {
    const path = workflowPathOf(workflow);
    const own = aliasOf(path)!;
    const { className, input } = namesOf(workflow.slug);
    const files: WrittenFile[] = [{ path, text: workflowSource(workflow), added: true }];

    // The module: what it imports, then what it lists.
    let [moduleText] = edited(module.path, module.text, (writer) => {
      moduleIn(writer);
      syncImports(writer, [], [className], own);
    });
    [moduleText] = edited(module.path, moduleText, (writer) =>
      addToModule(writer, moduleIn(writer), "providers", className),
    );

    if (workflow.trigger.type === "http") {
      if (!controller) return { refused: "Le contrôleur qui servira la route n'est pas donné." };
      if (controller.listed && controller.text === undefined) {
        return {
          refused: `Le contrôleur ${controller.className} du module est introuvable : ${controller.path}.`,
        };
      }
      if (!controller.listed && controller.text !== undefined) {
        return {
          refused: `${controller.path} existe sans être dans les controllers du module : ajoutez la route dans la vue Code.`,
        };
      }
      if (controller.text === undefined) {
        const alias = aliasOf(controller.path);
        if (alias === undefined) {
          return { refused: `${controller.path} n'est pas dans une application.` };
        }
        [moduleText] = edited(module.path, moduleText, (writer) =>
          syncImports(writer, [], [controller.className], alias),
        );
        [moduleText] = edited(module.path, moduleText, (writer) =>
          addToModule(writer, moduleIn(writer), "controllers", controller.className),
        );
        files.push({
          path: controller.path,
          text: controllerSource(controller, module.path, workflow, documented),
          added: true,
        });
      } else {
        const at = controller.path;
        let [text, constructed] = edited(at, controller.text, (writer) =>
          routeIn(writer, controller, workflow, documented),
        );
        const needs: [string[], string][] = [
          [[...nestNames(workflow), ...(constructed ? ["Inject"] : [])], NEST],
          [[className, input], own],
          [constructed ? ["Workflows"] : [], WORKFLOWS],
          [documented ? ["ApiOperation"] : [], "@nestjs/swagger"],
          [documented ? ["operationOf"] : [], DECORATOR],
        ];
        for (const [names, from] of needs) {
          [text] = edited(at, text, (writer) => syncImports(writer, [], names, from));
        }
        // A type is enough to read `z.output`: `import type { z }` does, unless the route has
        // parameters, and makes its schemas with `z`.
        const asValue = pathParametersOf(workflow.trigger.path).length > 0;
        [text] = edited(at, text, (writer) => {
          if (asValue) ensureValue(writer, "z", "zod");
          else if (!imported(writer, "zod").includes("z")) syncImports(writer, [], ["z"], "zod");
        });
        files.push({ path: at, text, added: false });
      }
    }
    files.splice(1, 0, { path: module.path, text: moduleText, added: false });
    return { files };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}
