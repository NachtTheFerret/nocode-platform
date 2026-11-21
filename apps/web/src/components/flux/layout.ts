import { boxKey, type FluxBox, type FluxGraph, keptKey } from "./graph";

/** The sizes of the Flux at 100 %, in px; a row follows the height the text gives it. */
export interface Geometry {
  margin: number;
  box: number;
  header: number;
  row: number;
  /** Between two columns of boxes: room for the ovals and their legs. */
  gutter: number;
  oval: { w: number; h: number };
  /** Between two boxes of one column, and above the band of the database. */
  stack: number;
  band: number;
}

export const GEOMETRY: Geometry = {
  margin: 24,
  box: 264,
  header: 40,
  row: 40,
  gutter: 208,
  oval: { w: 144, h: 24 },
  stack: 40,
  band: 48,
};

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A leg, from a row to an oval or from an oval to a row: its points, orthogonal. */
export interface Leg {
  key: string;
  event: string;
  row: string;
  /** From the emitting row to the oval, or from the oval to a row it starts or wakes. */
  toward: "oval" | "row";
  /** A wait, drawn dashed. */
  dashed: boolean;
  points: [number, number][];
}

export interface FluxLayout {
  boxes: Map<string, Rect>;
  rows: Map<string, Rect>;
  ovals: Map<string, Rect>;
  legs: Leg[];
  width: number;
  height: number;
}

/**
 * The column of each API: 0 for one nothing starts from another (called over HTTP, or on its own),
 * then one more than the APIs whose emissions start it. A cycle is broken where a walk along the
 * emissions comes back to an API on its way: a walk from the APIs called over HTTP first, then from
 * the others in the order declared. Where a chain starts stays in the first column.
 */
function columnsOf(graph: FluxGraph): Map<string, number> {
  const apis = graph.boxes.filter((box) => box.kind === "api");
  const targets = new Map<string, Set<string>>(apis.map((box) => [box.key, new Set()]));
  for (const event of graph.events) {
    for (const emitter of event.emitters) {
      for (const listener of event.listeners) {
        const from = boxKey(emitter.application);
        const to = boxKey(listener.application);
        if (from !== to) {
          targets.get(from)?.add(to);
        }
      }
    }
  }

  // The walk, forward: each step kept as a source of the API it reaches, but a step back to an API
  // on the way, which would close a cycle.
  const sources = new Map<string, string[]>(apis.map((box) => [box.key, []]));
  const reached = new Set<string>();
  const way = new Set<string>();
  const walk = (key: string) => {
    reached.add(key);
    way.add(key);
    for (const next of apis) {
      if (!targets.get(key)!.has(next.key) || way.has(next.key)) {
        continue;
      }
      sources.get(next.key)!.push(key);
      if (!reached.has(next.key)) {
        walk(next.key);
      }
    }
    way.delete(key);
  };
  const http = apis.filter((box) => box.rows.some((row) => row.http));
  for (const box of [...http, ...apis]) {
    if (!reached.has(box.key)) {
      walk(box.key);
    }
  }

  // With no cycle left, one more than the furthest of its sources.
  const column = new Map<string, number>();
  const rank = (key: string): number => {
    let value = column.get(key);
    if (value === undefined) {
      value = Math.max(0, ...sources.get(key)!.map((source) => rank(source) + 1));
      column.set(key, value);
    }
    return value;
  };
  for (const box of apis) {
    rank(box.key);
  }
  return column;
}

const center = (rect: Rect) => rect.y + rect.h / 2;
const right = (rect: Rect) => rect.x + rect.w;
const bottom = (rect: Rect) => rect.y + rect.h;

/**
 * Where everything goes: the APIs in columns by the flow of their events, each box beside the rows
 * that start it; the database, then the web apps, in a band under them; each event in the gutter
 * after the column that emits it, at the middle height of its rows, 40 px from the next one; the
 * positions kept by the viewer replace those of their boxes only.
 */
export function layoutFlux(
  graph: FluxGraph,
  geometry: Geometry = GEOMETRY,
  kept: Record<string, { x: number; y: number }> = {},
): FluxLayout {
  const { margin, box: width, header, row, gutter, oval, stack, band } = geometry;
  const columns = columnsOf(graph);
  const count = Math.max(1, ...[...columns.values()].map((column) => column + 1));
  const boxes = new Map<string, Rect>();
  const rows = new Map<string, Rect>();
  const heightOf = (box: FluxBox) =>
    box.kind === "database"
      ? header + 2 * row + 4
      : header + Math.max(1, box.rows.length) * row + 4;
  const place = (box: FluxBox, rect: Rect) => {
    const saved = kept[keptKey(box)];
    const at = saved ? { ...rect, x: saved.x, y: saved.y } : rect;
    boxes.set(box.key, at);
    box.rows.forEach((item, index) => {
      rows.set(item.key, { x: at.x, y: at.y + header + index * row, w: at.w, h: row });
    });
  };
  const columnX = (column: number) => margin + column * (width + gutter);

  // The APIs, column by column, each in the order declared.
  const apis = graph.boxes.filter((box) => box.kind === "api");
  for (let column = 0; column < count; column++) {
    let next = margin;
    for (const box of apis.filter((candidate) => columns.get(candidate.key) === column)) {
      // Beside what starts it: its first row started from an earlier column, level with its emitter.
      let target = next;
      for (const [index, item] of box.rows.entries()) {
        const emitter = item.listens
          ? graph.events
              .find((event) => event.name === item.listens)
              ?.emitters.find((candidate) => rows.has(candidate.key))
          : undefined;
        if (emitter) {
          target = center(rows.get(emitter.key)!) - (header + index * row + row / 2);
          break;
        }
      }
      const rect = {
        x: columnX(column),
        y: Math.max(next, target, margin),
        w: width,
        h: heightOf(box),
      };
      place(box, rect);
      next = rect.y + rect.h + stack;
    }
  }

  // The band: the database as wide as the columns, then each web app.
  const apiBottom = Math.max(margin - band, ...apis.map((box) => bottom(boxes.get(box.key)!)));
  const bandY = apis.length > 0 ? apiBottom + band : margin;
  let bandX = margin;
  // The database first, under the APIs that use it; then the web apps, in the order declared.
  const below = graph.boxes
    .filter((candidate) => candidate.kind !== "api")
    .toSorted((a, b) => Number(b.kind === "database") - Number(a.kind === "database"));
  for (const box of below) {
    const w = box.kind === "database" ? Math.max(width, count * (width + gutter) - gutter) : width;
    const rect = { x: bandX, y: bandY, w, h: heightOf(box) };
    place(box, rect);
    bandX = rect.x + rect.w + band;
  }

  // The ovals, in the gutter after the column that emits them (that starts them, with no
  // emitter), in the order of their height, 40 px apart at least.
  const ovals = new Map<string, Rect>();
  const byGutter = new Map<number, { name: string; target: number }[]>();
  for (const event of graph.events) {
    const ends = [...event.emitters, ...event.listeners, ...event.waiters].filter((item) =>
      rows.has(item.key),
    );
    if (ends.length === 0) {
      continue;
    }
    const anchor = event.emitters.find((item) => rows.has(item.key)) ?? ends[0]!;
    const anchorBox = boxes.get(boxKey(anchor.application))!;
    const gutterOf = Math.round((anchorBox.x - margin) / (width + gutter));
    const target = ends.reduce((sum, item) => sum + center(rows.get(item.key)!), 0) / ends.length;
    byGutter.set(gutterOf, [
      ...(byGutter.get(gutterOf) ?? []),
      { name: event.name, target: target - oval.h / 2 },
    ]);
  }
  for (const [gutterOf, items] of byGutter) {
    let next = margin;
    for (const item of items.toSorted(
      (a, b) => a.target - b.target || a.name.localeCompare(b.name),
    )) {
      const y = Math.max(next, Math.round(item.target));
      ovals.set(item.name, { x: columnX(gutterOf) + width + 32, y, w: oval.w, h: oval.h });
      next = y + stack;
    }
  }

  // The legs.
  const solid = [...boxes.values()];
  const crosses = (from: [number, number], to: [number, number]) =>
    solid.some((rect) => {
      const [x1, x2] = [Math.min(from[0], to[0]), Math.max(from[0], to[0])];
      const [y1, y2] = [Math.min(from[1], to[1]), Math.max(from[1], to[1])];
      return (
        x1 < right(rect) - 0.5 && x2 > rect.x + 0.5 && y1 < bottom(rect) - 0.5 && y2 > rect.y + 0.5
      );
    });
  const clear = (points: [number, number][]) =>
    points.every((point, index) => index === 0 || !crosses(points[index - 1]!, point));
  // Above everything: where a leg goes when its way through the gutters meets a box.
  const lane = margin / 2;
  const legs: Leg[] = [];
  for (const event of graph.events) {
    const shape = ovals.get(event.name);
    if (!shape) {
      continue;
    }
    const cy = center(shape);
    for (const emitter of event.emitters) {
      const at = rows.get(emitter.key);
      if (!at) {
        continue;
      }
      const y = center(at);
      const toRight = shape.x >= right(at);
      const start: [number, number] = toRight ? [right(at), y] : [at.x, y];
      const end: [number, number] = toRight ? [shape.x, cy] : [right(shape), cy];
      const bend = toRight ? right(at) + 16 : at.x - 16;
      let points: [number, number][] = [start, [bend, y], [bend, cy], end];
      if (!clear(points)) {
        points = [
          start,
          [bend, y],
          [bend, lane],
          [end[0] + (toRight ? -16 : 16), lane],
          [end[0] + (toRight ? -16 : 16), cy],
          end,
        ];
      }
      legs.push({
        key: `${emitter.key}>${event.name}`,
        event: event.name,
        row: emitter.key,
        toward: "oval",
        dashed: false,
        points,
      });
    }
    const ends = [
      ...event.listeners.map((item) => ({ item, dashed: false })),
      ...event.waiters.map((item) => ({ item, dashed: true })),
    ];
    for (const { item, dashed } of ends) {
      const at = rows.get(item.key);
      if (!at) {
        continue;
      }
      const y = center(at);
      let points: [number, number][];
      if (at.x >= right(shape)) {
        // To the right: out of the oval's end, along the gutter, into the row.
        const bend = right(shape) + 16;
        points = [
          [right(shape), cy],
          [bend, cy],
          [bend, y],
          [at.x, y],
        ];
      } else {
        // On its left: a bracket from under (or over) the oval's left end into the row's right edge.
        const x = shape.x + 16;
        const from: [number, number] = y >= cy ? [x, bottom(shape)] : [x, shape.y];
        points = [from, [x, y], [right(at), y]];
      }
      if (!clear(points)) {
        const exit: [number, number] = [right(shape), cy];
        const into = at.x >= right(shape) ? at.x - 16 : right(at) + 16;
        const edge = at.x >= right(shape) ? at.x : right(at);
        points = [
          exit,
          [right(shape) + 16, cy],
          [right(shape) + 16, lane],
          [into, lane],
          [into, y],
          [edge, y],
        ];
      }
      legs.push({
        key: `${event.name}>${item.key}${dashed ? ":wait" : ""}`,
        event: event.name,
        row: item.key,
        toward: "row",
        dashed,
        points,
      });
    }
  }

  const all = [...boxes.values(), ...ovals.values()];
  return {
    boxes,
    rows,
    ovals,
    legs,
    width: Math.max(...all.map(right), margin) + margin,
    height: Math.max(...all.map(bottom), margin) + margin,
  };
}
