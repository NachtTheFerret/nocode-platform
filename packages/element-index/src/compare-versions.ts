import type { IndexedWorkflow, OutlineNode, Reference, Trigger } from "./types";

/**
 * Whether the new code of a durable workflow can take over the runs under way of the old one
 * (conception, section 3, « Versioning des workflows »), and why not, in words for the commit
 * window: « étape label supprimée ».
 */
export interface VersionChange {
  breaking: boolean;
  reasons: string[];
}

/**
 * What a run replays, in the order of the code: the calls to the engine, and what decides which
 * of them run (the condition of an if, what a loop goes over). `block` says where it sits: a run
 * that went into a block replays it there.
 */
interface Entry {
  /** The same entry in both versions: the key the journal has, else its place in its block. */
  id: string;
  block: string;
  /** How the reasons name it, and whether that name is masculine (« groupe », « Si »). */
  name: string;
  masculine?: true;
  /** What it does that a run already journaled: another value breaks the replay. */
  does: string;
  /** What a reason says when `does` changes. */
  changed: string;
}

const eventOf = (event: string | undefined, reference: Reference | undefined) =>
  event ?? reference?.local ?? "";

/** The entries of a list of nodes, in order, each block's after its own entry. */
function entriesOf(nodes: OutlineNode[], block: string, out: Entry[]) {
  const counts = new Map<string, number>();
  /** The place of an entry with no key among those of its kind in its block. */
  const placeOf = (kind: string) => {
    const index = counts.get(kind) ?? 0;
    counts.set(kind, index + 1);
    return `${kind}@${block}#${index}`;
  };
  for (const node of nodes) {
    switch (node.kind) {
      case "step": {
        const database = node.database
          ? `${node.database.operation} ${node.database.tableName ?? node.database.table.local}`
          : "";
        const calls = node.calls ? `${node.calls.reference.local}.${node.calls.method}` : "";
        out.push({
          id: node.fullKey,
          block,
          name: `étape ${node.key}`,
          does: ["step", node.does, database, calls].join("|"),
          changed: `opération de l'étape ${node.key} changée`,
        });
        entriesOf(node.undo, `${block}/undo:${node.fullKey}`, out);
        break;
      }
      case "sleep":
        out.push({
          id: node.fullKey,
          block,
          name: `pause ${node.key}`,
          does: "sleep",
          changed: "",
        });
        break;
      case "wait":
        out.push({
          id: node.fullKey,
          block,
          name: `attente ${node.key}`,
          does: `wait|${eventOf(node.event, node.reference)}`,
          changed: `événement attendu par ${node.key} changé`,
        });
        break;
      case "group":
        out.push({
          id: node.fullKey,
          block,
          name: `groupe ${node.key}`,
          masculine: true,
          does: "group",
          changed: "",
        });
        entriesOf(node.body, `${block}/group:${node.fullKey}`, out);
        break;
      case "emit": {
        const event = eventOf(node.event, node.reference);
        out.push({
          id: placeOf("emit"),
          block,
          name: `émission de ${event || "l'événement"}`,
          does: `emit|${event}`,
          changed: `événement émis changé (${event})`,
        });
        break;
      }
      case "if": {
        const id = placeOf("if");
        out.push({
          id,
          block,
          name: "un Si",
          masculine: true,
          does: `if|${node.condition}`,
          changed: `condition d'un Si changée (${node.condition})`,
        });
        entriesOf(node.checks, `${id}/checks`, out);
        entriesOf(node.whenTrue, `${id}/then`, out);
        entriesOf(node.whenFalse, `${id}/else`, out);
        break;
      }
      case "for": {
        const id = placeOf("for");
        out.push({
          id,
          block,
          name: "une boucle",
          does: node.while === undefined ? `for|${node.over}` : `while|${node.while}`,
          changed:
            node.while === undefined
              ? `éléments d'une boucle changés (${node.over})`
              : `condition d'une boucle changée (${node.while})`,
        });
        entriesOf(node.body, `${id}/body`, out);
        break;
      }
      case "try": {
        const id = placeOf("try");
        entriesOf(node.try, `${id}/try`, out);
        entriesOf(node.catch, `${id}/catch`, out);
        entriesOf(node.finally, `${id}/finally`, out);
        break;
      }
      // A failure, an answer, a rollback and code journal nothing of their own.
      default:
        break;
    }
  }
  return out;
}

/** A participle agreed with the name of an entry. */
const agreed = (entry: Entry, participle: string) =>
  entry.masculine ? participle : `${participle}e`;

/** The trigger as a run sees it: an event named by its definition is that event. */
function triggerText(trigger: Trigger) {
  switch (trigger.type) {
    case "event":
      return `event ${eventOf(trigger.event, trigger.reference)}`;
    case "http":
      return `http ${trigger.method ?? ""} ${trigger.path ?? ""}`;
    default:
      return trigger.type;
  }
}

/**
 * Compares the code of a workflow before and after a change, by the rules of the conception:
 * adding steps at the end of the workflow, or changing a setting, is compatible; removing,
 * reordering or replacing a step, adding one in a block, changing what it does, its block or its
 * event, the condition of an if, what a loop goes over, or the trigger, is breaking. A workflow
 * that was started by HTTP has no run under way: it never breaks.
 *
 * Not seen yet: a value read after a transaction that it did not give back.
 */
export function compareVersions(before: IndexedWorkflow, after: IndexedWorkflow): VersionChange {
  if (before.trigger.type === "http") {
    return { breaking: false, reasons: [] };
  }
  const reasons: string[] = [];
  if (triggerText(before.trigger) !== triggerText(after.trigger)) {
    reasons.push("déclencheur changé");
  }

  const old = entriesOf(before.outline, "", []);
  const now = entriesOf(after.outline, "", []);
  const oldIds = new Set(old.map((entry) => entry.id));
  const byId = new Map(now.map((entry) => [entry.id, entry]));

  for (const entry of old) {
    const next = byId.get(entry.id);
    if (!next) {
      reasons.push(`${entry.name} ${agreed(entry, "supprimé")}`);
      continue;
    }
    if (next.block !== entry.block) {
      reasons.push(`${entry.name} ${agreed(entry, "déplacé")} dans un autre bloc`);
    } else if (next.does !== entry.does && next.changed) {
      // Said as the new code has it.
      reasons.push(next.changed);
    }
  }

  // The entries both have, in the order of each: a run replays them in its own.
  const kept = now.filter((entry) => oldIds.has(entry.id));
  const oldOrder = old.filter((entry) => byId.has(entry.id)).map((entry) => entry.id);
  if (kept.some((entry, index) => entry.id !== oldOrder[index])) {
    reasons.push("étapes réordonnées");
  }

  // What is new comes after all that was there, at the top of the workflow or in a block that is
  // new itself: a run under way replays the old part as it was, then goes on.
  const lastKept = now.findLastIndex((entry) => oldIds.has(entry.id));
  const added = new Set<string>();
  now.forEach((entry, index) => {
    if (oldIds.has(entry.id)) {
      return;
    }
    added.add(entry.id);
    const inNewBlock = [...added].some((id) => entry.block.startsWith(`${id}/`));
    if (index < lastKept) {
      reasons.push(`${entry.name} ${agreed(entry, "ajouté")} avant la fin`);
    } else if (entry.block !== "" && !inNewBlock) {
      reasons.push(`${entry.name} ${agreed(entry, "ajouté")} dans un bloc`);
    }
  });

  return { breaking: reasons.length > 0, reasons: [...new Set(reasons)] };
}
