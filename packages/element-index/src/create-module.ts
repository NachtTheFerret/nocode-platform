import type { Creation } from "./create-workflow";
import { syncImports } from "./edit-imports";
import { aliasOf, append, APP_SOURCE, edited, moduleIn, pascal } from "./edit-module";
import { indentOf, Refusal, refuse, type Writer } from "./edit-writer";
import { classes, importsOf } from "./read-file";
import { say } from "./say";
import { children } from "./syntax";

// « En faire un module » (mockup V3-explorateur, lot 6 of the big test): a folder of an
// application gets its NestJS module, named as the generator names one (`layout.ts`): the folder
// `orders/shipping` gives `shipping.module.ts` and `OrdersShippingModule`. It is made empty, and
// listed in the imports of the nearest module above it: the elements created in the folder then
// go in it. What the module above already provides stays there.

/** A folder under `src/`, as a module's path is written: `orders`, `order-items`. */
const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The path of a folder from the source of its application: `orders/shipping`; none outside it. */
function placeOf(folder: string) {
  const root = APP_SOURCE.exec(`${folder}/`)?.[1];
  if (root === undefined) return undefined;
  const inside = folder.slice(`${root}/src/`.length);
  return inside === "" ? undefined : inside;
}

/** The file of the module of a folder: `apps/api/src/billing/billing.module.ts`. */
export const modulePathOf = (folder: string) =>
  `${folder}/${folder.slice(folder.lastIndexOf("/") + 1)}.module.ts`;

/** The class of the module of a folder: `OrdersShippingModule` for `apps/api/src/orders/shipping`. */
export const moduleClassOf = (folder: string) =>
  `${pascal((placeOf(folder) ?? "").replaceAll("/", "-"))}Module`;

/** Why a folder cannot be made a module, or nothing. */
export function checkNewModule(folder: string): string | undefined {
  const place = placeOf(folder);
  if (place === undefined) {
    return say("create.modulePlace");
  }
  if (!/^[a-z]/.test(place) || !place.split("/").every((segment) => SEGMENT.test(segment))) {
    return say("create.moduleName");
  }
  return undefined;
}

const NEST = "@nestjs/common";

/** The text of a new module, empty, as the generator writes one with nothing in it. */
const moduleSource = (className: string) =>
  `import { Module } from ${JSON.stringify(NEST)};\n\n@Module({})\nexport class ${className} {}\n`;

/**
 * `className` in the imports of the module of `writer`, after the modules it imports: the list made
 * first, as Nest writes it, when it has none. The list may hold calls (`WorkflowsModule.forFeature`,
 * `LoggerModule.forRootAsync`), which the providers of a module never do.
 */
function importModule(writer: Writer, className: string) {
  const read = moduleIn(writer);
  const list = read.settings.get("imports");
  if (list === undefined) {
    const properties = read.object.getChildren("Property");
    const first = properties[0];
    if (!first) {
      append(writer, read.object, properties, `imports: [${className}]`);
      return;
    }
    const line = writer.lineAt(first.from);
    const ownLine = writer.text.slice(line.from, first.from).trim() === "";
    writer.change(
      first.from,
      first.from,
      `imports: [${className}],${ownLine ? `\n${indentOf(line.text)}` : " "}`,
    );
    return;
  }
  const items = children(list);
  if (list.name !== "ArrayExpression" || items.some((item) => item.name === "Spread")) {
    refuse(say("module.importsList"));
  }
  if (items.some((item) => writer.source.of(item) === className)) {
    refuse(say("module.imports", { name: className }));
  }
  append(writer, list, items, className);
}

/**
 * Makes `folder` a module: its file, and its class in the imports of `parent`, the nearest module
 * above it, with the import of its file. The files are not formatted: the API formats what it
 * saves.
 */
export function createModule(folder: string, parent: { path: string; text: string }): Creation {
  const refusal = checkNewModule(folder);
  if (refusal) return { refused: refusal };
  const path = modulePathOf(folder);
  const className = moduleClassOf(folder);
  const alias = aliasOf(path)!;
  try {
    let [parentText] = edited(parent.path, parent.text, (writer) => {
      moduleIn(writer);
      // A name the file has already would be declared twice.
      const from = importsOf(writer.source)[className];
      if (from !== undefined && from !== alias) {
        refuse(say("module.importsFrom", { path: parent.path, name: className, from }));
      }
      if (classes(writer.source).some((declared) => declared.name === className)) {
        refuse(say("module.declaresClass", { path: parent.path, name: className }));
      }
      syncImports(writer, [], [className], alias);
    });
    [parentText] = edited(parent.path, parentText, (writer) => importModule(writer, className));
    return {
      files: [
        { path, text: moduleSource(className), added: true },
        { path: parent.path, text: parentText, added: false },
      ],
    };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}
