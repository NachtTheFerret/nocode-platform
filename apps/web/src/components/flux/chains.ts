import type { Application } from "#src/api/generated/api.schemas";
import { i18n } from "#src/i18n/i18n";

import { eventKey, type FluxBox, type FluxEvent, type FluxGraph, type FluxRow } from "./graph";

/**
 * Where a chain begins: the trigger of its first workflow (an HTTP call, a schedule…), an event
 * that nothing here emits (`outside`), or, for workflows only a loop of events reaches, the event
 * the first of them listens to.
 */
export type ChainStart =
  | { kind: "trigger"; row: FluxRow }
  | { kind: "event"; event: FluxEvent; outside: boolean };

/**
 * What follows a workflow: an event it emits and the workflows that event starts (none: nobody
 * listens to it), or an event it waits for.
 */
export interface ChainLink {
  kind: "emits" | "waits";
  event: FluxEvent;
  next: ChainNode[];
}

/**
 * A workflow in a chain, and what follows it, the line it goes on first. A workflow already drawn
 * in the chain is drawn again where an event leads to it, without what follows it: `loop` when it
 * leads back to itself, `again` when two paths of the chain reach it.
 */
export interface ChainNode {
  row: FluxRow;
  repeat: "loop" | "again" | undefined;
  links: ChainLink[];
}

/** A chain: what starts it, and the workflows and events it goes through, from left to right. */
export interface Chain {
  /** What the folded state of the chain is kept by. */
  key: string;
  /** The application of its first workflow, whose group it is in. */
  application: Application;
  start: ChainStart;
  /** Its first workflows: one after a trigger, every listener after an event. */
  nodes: ChainNode[];
  /** Its workflows, each once, in the order they are drawn. */
  rows: FluxRow[];
  /** The events its workflows emit, each once. */
  emitted: FluxEvent[];
  /** The events its workflows wait for, each once. */
  waited: FluxEvent[];
}

/** An API and the chains that begin in it; none, and the chains its workflows are in. */
export interface ChainGroup {
  box: FluxBox;
  application: Application;
  chains: Chain[];
  /** The chains of other APIs that hold its workflows, where none begins in it. */
  holders: Chain[];
}

export interface FluxChains {
  groups: ChainGroup[];
  chains: Chain[];
  /** In how many chains each workflow is, by its key: a workflow two chains start is in both. */
  counts: Map<string, number>;
}

/**
 * The Flux as chains (mockup R-flux-chaines): each workflow no event starts begins one, from its
 * trigger; so does each event something listens to and nothing here emits, from outside. A chain
 * follows the events its workflows emit to the workflows they start, the first one on its line and
 * the others below; a workflow reached by two chains is in both. A workflow that only a loop of
 * events reaches begins a chain of its own, so that every workflow is in one.
 */
export function fluxChains(graph: FluxGraph): FluxChains {
  const events = new Map(graph.events.map((event) => [event.name, event]));
  const reached = new Set<string>();
  const chains: Chain[] = [];

  const chainOf = (
    key: string,
    application: Application,
    start: ChainStart,
    firsts: FluxRow[],
  ): Chain => {
    const drawn = new Map<string, FluxRow>();
    const emitted = new Map<string, FluxEvent>();
    const waited = new Map<string, FluxEvent>();
    const path = new Set<string>();
    const node = (row: FluxRow): ChainNode => {
      if (drawn.has(row.key)) {
        return { row, repeat: path.has(row.key) ? "loop" : "again", links: [] };
      }
      drawn.set(row.key, row);
      reached.add(row.key);
      path.add(row.key);
      const sent = row.emits.flatMap((name) => events.get(name) ?? []);
      // On its line, the first event that starts something; then the others, then its waits.
      const links: ChainLink[] = [
        ...sent.filter((event) => event.listeners.length > 0),
        ...sent.filter((event) => event.listeners.length === 0),
      ].map((event) => ({ kind: "emits", event, next: [] }));
      for (const name of row.waits) {
        const event = events.get(name);
        if (event) {
          links.push({ kind: "waits", event, next: [] });
          waited.set(event.name, event);
        }
      }
      for (const link of links) {
        if (link.kind === "emits") {
          emitted.set(link.event.name, link.event);
          link.next = link.event.listeners.map(node);
        }
      }
      path.delete(row.key);
      return { row, repeat: undefined, links };
    };
    const nodes = firsts.map(node);
    return {
      key,
      application,
      start,
      nodes,
      rows: [...drawn.values()],
      emitted: [...emitted.values()],
      waited: [...waited.values()],
    };
  };

  const rows = [...graph.rows.values()];
  for (const row of rows) {
    if (!row.listens) {
      chains.push(chainOf(`chain:${row.key}`, row.application, { kind: "trigger", row }, [row]));
    }
  }
  for (const event of graph.events) {
    const first = event.listeners[0];
    if (first && event.emitters.length === 0) {
      chains.push(
        chainOf(
          `chain:${eventKey(event.name)}`,
          first.application,
          { kind: "event", event, outside: true },
          event.listeners,
        ),
      );
    }
  }
  for (const row of rows) {
    const event = row.listens === undefined ? undefined : events.get(row.listens);
    if (!reached.has(row.key) && event) {
      chains.push(
        chainOf(`chain:${row.key}`, row.application, { kind: "event", event, outside: false }, [
          row,
        ]),
      );
    }
  }

  const counts = new Map<string, number>();
  for (const chain of chains) {
    for (const row of chain.rows) {
      counts.set(row.key, (counts.get(row.key) ?? 0) + 1);
    }
  }
  const groups: ChainGroup[] = [];
  for (const box of graph.boxes) {
    const application = box.application;
    if (box.kind !== "api" || !application) {
      continue;
    }
    const own = chains.filter((chain) => chain.application.id === application.id);
    const keys = new Set(box.rows.map((row) => row.key));
    groups.push({
      box,
      application,
      chains: own,
      holders:
        own.length > 0 ? [] : chains.filter((chain) => chain.rows.some((row) => keys.has(row.key))),
    });
  }
  return { groups, chains, counts };
}

/** What starts a chain, in words: `POST /orders`, « Planifié », `order.delivered de l'extérieur`. */
export function startText(start: ChainStart): string {
  if (start.kind === "event") {
    return start.outside
      ? i18n.t("flow:start.fromOutside", { event: start.event.name })
      : start.event.name;
  }
  const origin = start.row.origin;
  return origin?.type === "http" && origin.method && origin.path
    ? `${origin.method} ${origin.path}`
    : start.row.trigger;
}

/** What a filter finds in a chain: its workflows and its events whose name holds the words. */
export interface ChainMatch {
  rows: Set<string>;
  events: Set<string>;
}

/**
 * What of a chain the words of a filter name, case and accents aside: a workflow by its slug or its
 * name, an event by its name or its label; nothing, when they name nothing in it.
 */
export function matchOf(chain: Chain, words: string): ChainMatch | undefined {
  const wanted = fold(words.trim());
  if (wanted === "") {
    return undefined;
  }
  const has = (value: string | null) => value !== null && fold(value).includes(wanted);
  const rows = new Set(
    chain.rows.filter((row) => has(row.slug) || has(row.name)).map((row) => row.key),
  );
  const named = [
    ...(chain.start.kind === "event" ? [chain.start.event] : []),
    ...chain.emitted,
    ...chain.waited,
  ];
  const events = new Set(
    named.filter((event) => has(event.name) || has(event.label)).map((event) => event.name),
  );
  return rows.size + events.size > 0 ? { rows, events } : undefined;
}

/** Lower case, without accents: « Expédier » is found by « expedier ». */
function fold(value: string) {
  return value
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("fr");
}
