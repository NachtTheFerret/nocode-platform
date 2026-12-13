import type { SyntaxNode } from "@lezer/common";

import { applyChanges } from "./edit";
import { indentOf, refuse, Writer } from "./edit-writer";
import { classes, decoratorSettings, importsOf } from "./read-file";
import { children } from "./syntax";

// What a new element writes in the NestJS module that provides or declares it, and the names it
// takes in an application (V3-nouvel-element, lot 8 of the big test).

/** The source folder of an application: `apps/api/src`. */
export const APP_SOURCE = /^(apps\/[^/]+)\/src(?:\/|$)/;

/**
 * The module of the workflow engine, as the generator writes it. It provides no element of the
 * project: its own controller, which imports `Workflows` from it, would be imported back by it
 * (a cycle that stops the app at its start), and its first `@Module` is only loaded through
 * `forFeature`. The module of the application above it does.
 */
export const isEngineModule = (path: string) =>
  /^apps\/[^/]+\/src\/workflows\/workflows\.module\.ts$/.test(path);

const words = (slug: string) => slug.split("-").filter((word) => word !== "");

/** `notify-carrier` gives `NotifyCarrier`. */
export const pascal = (slug: string) =>
  words(slug)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join("");

/** `notify-carrier` gives `notifyCarrier`. */
export const camel = (slug: string) => {
  const name = pascal(slug);
  return name[0]!.toLowerCase() + name.slice(1);
};

/** How a file of an application imports another of it: `#src/orders/orders.controller`. */
export function aliasOf(path: string) {
  const root = APP_SOURCE.exec(path)?.[1];
  return root === undefined
    ? undefined
    : `#src/${path.slice(`${root}/src/`.length, -".ts".length)}`;
}

/**
 * The class decorated with `@Module` in a file, and the object it is given. `what` is the element
 * a refusal tells to add by hand: « le workflow ».
 */
export function moduleIn(writer: Writer, what = "le workflow") {
  if (isEngineModule(writer.path)) {
    refuse(
      `Le module du moteur ne fournit pas ${what} : choisissez un autre dossier de l'application.`,
    );
  }
  for (const declared of classes(writer.source)) {
    const decorator = decoratorSettings(declared.decorators, "Module", writer.source);
    if (!decorator) continue;
    const { object } = decorator;
    if (object?.name !== "ObjectExpression") {
      refuse(
        `Les réglages de ce module ne sont pas un objet écrit : ajoutez ${what} dans la vue Code.`,
      );
    }
    if (object.getChildren("Property").some((property) => property.firstChild?.name === "Spread")) {
      refuse(`Ce module est écrit avec « ... » : ajoutez ${what} dans la vue Code.`);
    }
    return { className: declared.name, object, settings: decorator.settings };
  }
  return refuse("Ce fichier n'a pas de classe @Module.");
}

/**
 * The classes of a list of a module (`providers: [A, B]`), refused when it is not one written.
 * Providers may also be objects (`{ provide: APP_PIPE, useValue: … }`, as the generator writes
 * those of `app.module.ts`): a class goes after them all the same.
 */
export function listOf(
  writer: Writer,
  list: SyntaxNode | undefined,
  key: string,
  what = "le workflow",
) {
  if (list === undefined) return [];
  const items = children(list);
  const written = (item: SyntaxNode) =>
    item.name === "VariableName" || (key === "providers" && item.name === "ObjectExpression");
  if (list.name !== "ArrayExpression" || !items.every(written)) {
    refuse(
      `Les ${key} de ce module ne sont pas une liste de classes : ajoutez ${what} dans la vue Code.`,
    );
  }
  return items.flatMap((item) => (item.name === "VariableName" ? [writer.source.of(item)] : []));
}

/**
 * Adds `item` after the last item of a list or an object (`[A, B]`, `{ a, b }`), on a line of its
 * own when they are one per line, its comma as theirs: before the closing bracket of an empty one.
 */
export function append(
  writer: Writer,
  list: SyntaxNode,
  items: readonly SyntaxNode[],
  item: string,
) {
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
export function addToModule(
  writer: Writer,
  read: ReturnType<typeof moduleIn>,
  key: string,
  name: string,
  what = "le workflow",
) {
  const list = read.settings.get(key);
  if (list !== undefined) {
    if (listOf(writer, list, key, what).includes(name))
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
export function edited<T>(path: string, text: string, edit: (writer: Writer) => T): [string, T] {
  const writer = new Writer(path, text);
  const result = edit(writer);
  return [applyChanges(text, writer.changes), result];
}

/** The names a file imports from a module, its type imports included. */
export function imported(writer: Writer, module: string) {
  return Object.entries(importsOf(writer.source))
    .filter(([, from]) => from === module)
    .map(([name]) => name);
}
