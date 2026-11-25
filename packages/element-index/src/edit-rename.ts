import { checkMethodName, checkSiblings, prefixesOf, prefixOf } from "./edit-names";
import { setOption } from "./edit-options";
import { referencesTo } from "./edit-remove";
import { checkKey, quoted, refuse, type Writer } from "./edit-writer";
import { argumentsOf } from "./syntax";
import type { KeyedNode } from "./types";

// Renaming a part: the method of a step written as one, with its calls and the undo that names
// it; or the key of a step written in place, a group, a sleep or a wait.

export function renamePart(writer: Writer, at: number, undo: boolean | undefined, name: string) {
  const { node, workflow } = writer.part(at, undo);
  if (!("key" in node)) refuse("Cette partie n'a pas de nom.");
  if (name === node.key) return;
  if (node.kind === "step" && node.calls) {
    refuse("Cette étape est celle d'une fonction : renommez-la dans son fichier.");
  }
  if (node.kind === "step" && node.method) {
    writer.classOf(workflow);
    checkMethodName(writer, workflow, name);
    const step = writer.stepAt(workflow, node.method);
    const methodName = step.node.getChild("PropertyDefinition");
    if (!methodName) refuse("Cette méthode n'a pas de nom à changer.");
    if (step.settings.has("key")) {
      refuse("Cette étape a une clé à elle (key) : changez-la dans le code.");
    }
    const methodAt = node.method.from;
    const calls = (other: KeyedNode) => other.kind === "step" && other.method?.from === methodAt;
    checkSiblings(workflow, name, prefixesOf(workflow, calls), calls);
    const { members, undos } = referencesTo(writer, workflow, step.name);
    writer.change(methodName.from, methodName.to, name);
    for (const member of members) {
      const property = member.lastChild;
      if (property) writer.change(property.from, property.to, name);
    }
    for (const value of undos) writer.change(value.from, value.to, quoted(name));
    return;
  }
  checkKey(name);
  checkSiblings(workflow, name, [prefixOf(node)], (other) => other === node);
  const call = writer.syntaxAt(at, "CallExpression");
  switch (node.kind) {
    case "step":
    case "group": {
      const first = argumentsOf(call)[0];
      if (!first || first.name !== "String") {
        refuse("Cette clé n'est pas écrite telle quelle : changez-la dans le code.");
      }
      writer.change(first.from, first.to, quoted(name));
      return;
    }
    case "sleep":
    case "wait": {
      const key = writer.source.properties(argumentsOf(call)[1]).get("key");
      if (key && key.name !== "String") {
        refuse("Cette clé n'est pas écrite telle quelle : changez-la dans le code.");
      }
      setOption(writer, call, 1, "key", quoted(name));
      return;
    }
  }
}
