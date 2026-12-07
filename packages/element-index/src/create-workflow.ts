import type { SyntaxNode } from "@lezer/common";

import { applyChanges } from "./edit";
import { syncImports } from "./edit-imports";
import { indentOf, quoted, Refusal, refuse, Writer } from "./edit-writer";
import { resolveImport } from "./places";
import { classes, decoratorSettings, importsOf } from "./read-file";
import { children } from "./syntax";

// A new workflow, written where the project's conventions want it (V3-nouvel-element, lot 8 of
// the big test): its file, its class in the providers of its module, and, for an HTTP trigger, its
// route in the controller of that module, created and listed when the module has none. In a
// generated app `route` only describes the workflow to the admin API: the controller serves it.

/** The methods the route of a new workflow answers. */
export const NEW_ROUTE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type NewRouteMethod = (typeof NEW_ROUTE_METHODS)[number];

/** What starts a new workflow: a request, or an event of its application. */
export type NewTrigger =
  | { type: "http"; method: NewRouteMethod; path: string }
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
const APP_SOURCE = /^(apps\/[^/]+)\/src(?:\/|$)/;
const DECORATOR = "#src/workflows/workflow.decorator";
const WORKFLOWS = "#src/workflows/workflows.module";
const NEST = "@nestjs/common";
/** The methods whose input comes in the body; the others take it from the query. */
const WITH_BODY = new Set<NewRouteMethod>(["POST", "PUT", "PATCH"]);

/** Whether a text is written as the engine wants a slug. */
export const isSlug = (text: string) => SLUG.test(text);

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

const words = (slug: string) => slug.split("-").filter((word) => word !== "");
const pascal = (slug: string) =>
  words(slug)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join("");
const camel = (slug: string) => {
  const name = pascal(slug);
  return name[0]!.toLowerCase() + name.slice(1);
};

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

/** How a file of an application imports another of it: `#src/orders/orders.controller`. */
function aliasOf(path: string) {
  const root = APP_SOURCE.exec(path)?.[1];
  return root === undefined
    ? undefined
    : `#src/${path.slice(`${root}/src/`.length, -".ts".length)}`;
}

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
    const { method, path } = workflow.trigger;
    if (!(NEW_ROUTE_METHODS as readonly string[]).includes(method)) {
      return `La méthode ${method} n'est pas une de ${NEW_ROUTE_METHODS.join(", ")}.`;
    }
    if (!path.startsWith("/")) return "Le chemin commence par / : /notify-carrier.";
    if (path.includes(":")) {
      // The input of a new workflow has no field: a parameter would reach nothing.
      return "Un paramètre de chemin (:id) s'ajoute ensuite dans la vue Code, dans le workflow et dans son contrôleur.";
    }
    if (!/^\/[\w\-.~/]*$/.test(path)) {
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
    // Exported: the controller validates the request with it.
    declarations.push(
      `export const ${input} = z.object({});`,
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

/** The class decorated with `@Module` in a file, and the object it is given. */
function moduleIn(writer: Writer) {
  for (const declared of classes(writer.source)) {
    const decorator = decoratorSettings(declared.decorators, "Module", writer.source);
    if (!decorator) continue;
    const { object } = decorator;
    if (object?.name !== "ObjectExpression") {
      refuse(
        "Les réglages de ce module ne sont pas un objet écrit : ajoutez le workflow dans la vue Code.",
      );
    }
    if (object.getChildren("Property").some((property) => property.firstChild?.name === "Spread")) {
      refuse("Ce module est écrit avec « ... » : ajoutez le workflow dans la vue Code.");
    }
    return { className: declared.name, object, settings: decorator.settings };
  }
  return refuse("Ce fichier n'a pas de classe @Module.");
}

/** The names of a list of a module (`providers: [A, B]`), refused when it is not one written. */
function listOf(writer: Writer, list: SyntaxNode | undefined, key: string) {
  if (list === undefined) return [];
  const items = children(list);
  if (list.name !== "ArrayExpression" || items.some((item) => item.name !== "VariableName")) {
    refuse(
      `Les ${key} de ce module ne sont pas une liste de classes : ajoutez le workflow dans la vue Code.`,
    );
  }
  return items.map((item) => writer.source.of(item));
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

/**
 * Adds `item` after the last item of a list or an object (`[A, B]`, `{ a, b }`), on a line of its
 * own when they are one per line, its comma as theirs: before the closing bracket of an empty one.
 */
function append(writer: Writer, list: SyntaxNode, items: readonly SyntaxNode[], item: string) {
  const last = items.at(-1);
  if (!last) {
    const open = list.firstChild!;
    writer.change(open.to, open.to, item);
    return;
  }
  const comma = last.nextSibling?.name === "," ? last.nextSibling : undefined;
  const lineOfLast = writer.lineAt(last.from);
  const oneLine = writer.lineAt(list.from).from === lineOfLast.from;
  if (oneLine) {
    writer.change(last.to, last.to, `, ${item}`);
  } else if (comma) {
    writer.change(comma.to, comma.to, `\n${indentOf(lineOfLast.text)}${item},`);
  } else {
    writer.change(last.to, last.to, `,\n${indentOf(lineOfLast.text)}${item}`);
  }
}

/** `name` in the list `key` of a module, the list made when it has none. */
function addToModule(writer: Writer, read: ReturnType<typeof moduleIn>, key: string, name: string) {
  const list = read.settings.get(key);
  if (list !== undefined) {
    if (listOf(writer, list, key).includes(name))
      refuse(`Ce module a déjà ${name} dans ses ${key}.`);
    append(writer, list, children(list), name);
    return;
  }
  const properties = read.object.getChildren("Property");
  // The controllers before the providers, as Nest's examples write them.
  const providers = properties.find(
    (property) => writer.source.entry(property)?.key === "providers",
  );
  if (key === "controllers" && providers) {
    const line = writer.lineAt(providers.from);
    const ownLine = line.text.trim().startsWith("providers");
    writer.change(
      providers.from,
      providers.from,
      `${key}: [${name}],${ownLine ? `\n${indentOf(line.text)}` : " "}`,
    );
    return;
  }
  append(writer, read.object, properties, `${key}: [${name}]`);
}

/**
 * The text once `edit` made its changes, and what it gave back. Each edit reads the text again:
 * two new import lines put at the same place by two edits of one writer would come out reversed.
 */
function edited<T>(path: string, text: string, edit: (writer: Writer) => T): [string, T] {
  const writer = new Writer(path, text);
  const result = edit(writer);
  return [applyChanges(text, writer.changes), result];
}

/** The names a file imports from a module, its type imports included. */
function imported(writer: Writer, module: string) {
  return Object.entries(importsOf(writer.source))
    .filter(([, from]) => from === module)
    .map(([name]) => name);
}

/** The text of a new controller that serves the route of `workflow`. */
function controllerSource(place: ControllerPlace, modulePath: string, workflow: NewWorkflow) {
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
  routeIn(writer, place, workflow);
  const text = applyChanges(writer.text, writer.changes);
  const imports = [
    `import { ${[...new Set(["Controller", "Inject", ...nestNames(workflow)])].toSorted().join(", ")} } from ${quoted(NEST)};`,
    ...(tag === undefined ? [] : ['import { ApiTags } from "@nestjs/swagger";']),
    'import { z } from "zod";',
    "",
    // The project's in the order of their modules.
    ...[
      [
        aliasOf(workflowPathOf(workflow))!,
        `${namesOf(workflow.slug).input}, ${namesOf(workflow.slug).className}`,
      ],
      [WORKFLOWS, "Workflows"],
    ]
      .toSorted(([a], [b]) => a!.localeCompare(b!))
      .map(([from, names]) => `import { ${names} } from ${quoted(from!)};`),
  ];
  return `${imports.join("\n")}\n\n${text}`;
}

/** The decorators of `@nestjs/common` a route of `workflow` needs. */
function nestNames(workflow: NewWorkflow) {
  if (workflow.trigger.type !== "http") return [];
  const { method } = workflow.trigger;
  return [method[0] + method.slice(1).toLowerCase(), WITH_BODY.has(method) ? "Body" : "Query"];
}

/**
 * The route of `workflow` at the end of the class of a controller, which receives `Workflows` in
 * its constructor, one made when it has none: whether it was made. Its imports are not written:
 * the caller writes them.
 */
function routeIn(writer: Writer, place: ControllerPlace, workflow: NewWorkflow): boolean {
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
  const route = [
    `@${method[0]}${method.slice(1).toLowerCase()}(${quoted(path)})`,
    `async ${handler}(@${from}({ schema: ${input} }) ${value}: z.output<typeof ${input}>) {`,
    `${unit}return this.${field}.run(${className}, ${value});`,
    "}",
  ].map((line) => `${unit}${line}`);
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
 */
export function createWorkflow(
  workflow: NewWorkflow,
  module: { path: string; text: string },
  controller?: ControllerPlace & { text: string | undefined },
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
          text: controllerSource(controller, module.path, workflow),
          added: true,
        });
      } else {
        const at = controller.path;
        let [text, constructed] = edited(at, controller.text, (writer) =>
          routeIn(writer, controller, workflow),
        );
        const needs: [string[], string][] = [
          [[...nestNames(workflow), ...(constructed ? ["Inject"] : [])], NEST],
          [[className, input], own],
          [constructed ? ["Workflows"] : [], WORKFLOWS],
        ];
        for (const [names, from] of needs) {
          [text] = edited(at, text, (writer) => syncImports(writer, [], names, from));
        }
        // A type is enough to read `z.output`: `import type { z }` does.
        [text] = edited(at, text, (writer) => {
          if (!imported(writer, "zod").includes("z")) syncImports(writer, [], ["z"], "zod");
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
