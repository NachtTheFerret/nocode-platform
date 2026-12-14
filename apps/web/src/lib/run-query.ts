import { needsRevision3 as readerNeedsRevision3 } from "@repo/environment-reader";
import { RUN_ORDERS, RUN_STATUSES, type RunStatus, runStatusSchema } from "@repo/schemas";
import { z } from "zod";

import type { ListEnvironmentRunsParams } from "#src/api/generated/api.schemas";
import { plain, quoted, tokensOf, wordIndex } from "#src/lib/query-words";

// The query of the list of runs (ADR 0018): what the address keeps, a parameter per condition, and
// the words the query bar shows and reads, `statut:échoué workflow:ship-order depuis:24h dupont`.
// The facets and the bar write the same query.

/** How the runs are sorted: the most recent first (by default), the oldest, the longest, the shortest. */
export type RunOrder = (typeof RUN_ORDERS)[number];

/** Statuses with commas: one the list does not know drops the parameter. */
const statusList = z
  .string()
  .refine((value) => value.split(",").every((part) => runStatusSchema.safeParse(part).success));

/**
 * The conditions of the list, as the address keeps them: a value it cannot read drops its
 * parameter, never the page. Parsed, it keeps these alone: the address holds more.
 */
export const runQuerySchema = z.object({
  /** Slugs, with commas. */
  workflow: z.string().optional().catch(undefined),
  /** Statuses, with commas. */
  status: statusList.optional().catch(undefined),
  version: z.coerce.number().int().min(1).optional().catch(undefined),
  /** A span back from now (`30m`, `24h`, `7j`) or a date (`2026-11-01`): read when the list is. */
  since: z.string().optional().catch(undefined),
  /** The same: started before it. */
  before: z.string().optional().catch(undefined),
  /** `>5s`, `<1m`, `2s..10s`. */
  duration: z.string().optional().catch(undefined),
  step: z.string().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
  /** Words of the input. */
  q: z.string().optional().catch(undefined),
  sort: z.enum(RUN_ORDERS).optional().catch(undefined),
});

/** The conditions of the list, as the address keeps them. */
export type RunQuery = z.infer<typeof runQuerySchema>;

/** How the page is sorted, in a few words. */
export const ORDER_SAID: Record<RunOrder, string> = {
  recent: "du plus récent au plus ancien",
  oldest: "du plus ancien au plus récent",
  longest: "du plus long au plus court",
  shortest: "du plus court au plus long",
};

/**
 * The statuses a project filters on today. `paused` comes with the actions on runs (conception,
 * phase 3, step 3): a project before them answers 400 to `status=paused`.
 */
export const FILTERED_STATUSES = RUN_STATUSES.filter(
  (status) => status !== "paused" && status !== "blocked",
);

/** The statuses as the bar writes them, in French. */
export const STATUS_WORDS: Record<RunStatus, string> = {
  pending: "en-file",
  running: "en-cours",
  sleeping: "en-sommeil",
  waiting: "en-attente",
  paused: "en-pause",
  blocked: "bloqué",
  completed: "terminé",
  failed: "échoué",
  cancelled: "annulé",
};

/** The orders as the bar writes them, in French. */
export const ORDER_WORDS: Record<RunOrder, string> = {
  recent: "récent",
  oldest: "ancien",
  longest: "long",
  shortest: "court",
};

/** The periods the facet offers, and the bar after `depuis:`. */
export const PERIODS: readonly { value: string; label: string }[] = [
  { value: "1h", label: "1 h" },
  { value: "24h", label: "24 h" },
  { value: "7j", label: "7 jours" },
  { value: "30j", label: "30 jours" },
];

/** The durations the facet offers, and the bar after `durée:`. */
export const DURATIONS: readonly { value: string; label: string }[] = [
  { value: "<1s", label: "moins d'1 s" },
  { value: ">1s", label: "plus d'1 s" },
  { value: ">10s", label: "plus de 10 s" },
  { value: ">1m", label: "plus d'1 min" },
];

/** The French key of each condition, as the bar writes it. */
const KEY_WORDS: Record<Exclude<keyof RunQuery, "q">, string> = {
  status: "statut",
  workflow: "workflow",
  version: "version",
  since: "depuis",
  before: "avant",
  duration: "durée",
  step: "étape",
  error: "erreur",
  sort: "tri",
};

/** The words a key of the bar completes to: its French name. */
export const BAR_KEYS = Object.values(KEY_WORDS);

/** The keys of the bar: in French, by their names in the code, and a short name or two. */
const KEYS = wordIndex(KEY_WORDS, { workflow: ["wf"], version: ["v"] });
const STATUS_BY_WORD = wordIndex(STATUS_WORDS);
const ORDER_BY_WORD = wordIndex(ORDER_WORDS);

/** A span back from now: `30m`, `24h`, `7j` (or `7d`). */
const SPAN = /^(\d{1,5})(m|h|j|d)$/i;
/** A day (`2026-11-01`) or an instant. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A duration: `200ms`, `5s`, `2m`, `1h`. */
const AMOUNT = /^(\d+(?:[.,]\d+)?)(ms|s|m|h)$/i;

/** Milliseconds of `5s`, `200ms`, `2m`; undefined for what is not one. */
export function millisecondsOf(text: string) {
  const match = AMOUNT.exec(text.trim());
  if (!match) {
    return undefined;
  }
  const value = Number(match[1]!.replace(",", "."));
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[match[2]!.toLowerCase() as "ms"]!;
  return Math.round(value * unit);
}

/** The bounds of a duration: `>5s`, `<1m`, `2s..10s`; undefined for what is not one. */
export function durationBounds(text: string): { min?: number; max?: number } | undefined {
  const value = text.trim();
  if (value.startsWith(">")) {
    const min = millisecondsOf(value.slice(1).replace(/^=/, ""));
    return min === undefined ? undefined : { min };
  }
  if (value.startsWith("<")) {
    const max = millisecondsOf(value.slice(1).replace(/^=/, ""));
    return max === undefined ? undefined : { max };
  }
  const [low, high, ...rest] = value.split("..");
  if (high === undefined || rest.length > 0) {
    return undefined;
  }
  const min = millisecondsOf(low!);
  const max = millisecondsOf(high);
  return min === undefined || max === undefined || min > max ? undefined : { min, max };
}

/** The instant a `since` or a `before` names, read now; undefined for what is not one. */
export function instantOf(text: string, now = Date.now()) {
  const span = SPAN.exec(text.trim());
  if (span) {
    const unit = { m: 60_000, h: 3_600_000, j: 86_400_000, d: 86_400_000 }[
      span[2]!.toLowerCase() as "m"
    ]!;
    return new Date(now - Number(span[1]) * unit).toISOString();
  }
  if (DAY.test(text.trim())) {
    // The start of that day, where the viewer is.
    const date = new Date(`${text.trim()}T00:00:00`);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const time = Date.parse(text);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

export interface ParsedQuery {
  query: RunQuery;
  /** What the bar could not read, said in a sentence each. */
  problems: string[];
}

/** The query the words of the bar say, and what it could not read in them. */
export function parseQuery(text: string): ParsedQuery {
  const query: RunQuery = {};
  const problems: string[] = [];
  const words: string[] = [];
  for (const token of tokensOf(text)) {
    const key = token.key === undefined ? undefined : KEYS.get(plain(token.key));
    if (token.key !== undefined && key === undefined) {
      problems.push(`« ${token.key} » n'est pas un filtre : ${BAR_KEYS.join(", ")}.`);
      continue;
    }
    if (key === undefined) {
      words.push(token.value);
      continue;
    }
    const value = token.value.trim();
    if (value === "") {
      problems.push(`« ${token.key}: » attend une valeur.`);
      continue;
    }
    switch (key) {
      case "status": {
        const statuses = value.split(",").map((part) => STATUS_BY_WORD.get(plain(part)));
        if (statuses.some((status) => status === undefined)) {
          problems.push(
            `« ${value} » : des statuts parmi ${FILTERED_STATUSES.map(
              (status) => STATUS_WORDS[status],
            ).join(", ")}.`,
          );
        } else {
          query.status = [...new Set(statuses)].join(",");
        }
        break;
      }
      case "workflow":
        query.workflow = value
          .split(",")
          .filter((part) => part !== "")
          .join(",");
        break;
      case "version": {
        const version = Number(value);
        if (Number.isInteger(version) && version >= 1) {
          query.version = version;
        } else {
          problems.push(`« ${value} » n'est pas une version : un nombre, 1 ou plus.`);
        }
        break;
      }
      case "since":
      case "before":
        if (instantOf(value) === undefined) {
          problems.push(`« ${value} » : une durée (30m, 24h, 7j) ou une date (2026-11-01).`);
        } else {
          query[key] = value;
        }
        break;
      case "duration":
        if (durationBounds(value) === undefined) {
          problems.push(`« ${value} » : une durée comme >5s, <1m ou 2s..10s.`);
        } else {
          query.duration = value;
        }
        break;
      case "sort": {
        const order = ORDER_BY_WORD.get(plain(value));
        if (order === undefined) {
          problems.push(`« ${value} » : un tri parmi ${Object.values(ORDER_WORDS).join(", ")}.`);
        } else {
          query.sort = order === "recent" ? undefined : order;
        }
        break;
      }
      case "step":
      case "error":
        query[key] = value;
        break;
    }
  }
  const q = words.join(" ").trim();
  if (q !== "") {
    query.q = q;
  }
  return { query, problems };
}

/**
 * The words of the bar for a query, a condition each, by its French key; then the words of the
 * input, under `q`.
 */
export function queryParts(query: RunQuery) {
  const parts: { key: keyof RunQuery; text: string }[] = [];
  if (query.status) {
    const words = query.status
      .split(",")
      // Its own words alone: a view may keep one that is no status, `constructor` too.
      .map((status) =>
        Object.hasOwn(STATUS_WORDS, status) ? STATUS_WORDS[status as RunStatus] : status,
      );
    parts.push({ key: "status", text: `${KEY_WORDS.status}:${words.join(",")}` });
  }
  if (query.workflow) {
    parts.push({ key: "workflow", text: `${KEY_WORDS.workflow}:${query.workflow}` });
  }
  if (query.version !== undefined) {
    parts.push({ key: "version", text: `${KEY_WORDS.version}:${query.version}` });
  }
  for (const key of ["since", "before", "duration", "step", "error"] as const) {
    const value = query[key];
    if (value) {
      parts.push({ key, text: `${KEY_WORDS[key]}:${quoted(value)}` });
    }
  }
  if (query.sort && query.sort !== "recent") {
    parts.push({ key: "sort", text: `${KEY_WORDS.sort}:${ORDER_WORDS[query.sort]}` });
  }
  if (query.q) {
    parts.push({ key: "q", text: query.q });
  }
  return parts;
}

/** The words of the bar for a query: each condition by its French key, then the words of the input. */
export const queryText = (query: RunQuery) =>
  queryParts(query)
    .map((part) => part.text)
    .join(" ");

/** Whether a query asks anything at all. */
export const isFiltered = (query: RunQuery) =>
  (Object.keys(query) as (keyof RunQuery)[]).some((key) => query[key] !== undefined);

/** How the API sorts for each order: the most recent first unless asked. */
const ORDER_PARAMS: Record<RunOrder, Pick<ListEnvironmentRunsParams, "sort" | "order">> = {
  recent: {},
  oldest: { sort: "createdAt", order: "asc" },
  longest: { sort: "duration", order: "desc" },
  shortest: { sort: "duration", order: "asc" },
};

/** The conditions of the API for a query, its spans read now: what the facets count. */
export function apiConditions(query: RunQuery, now = Date.now()) {
  const bounds = query.duration ? durationBounds(query.duration) : undefined;
  return {
    workflow: query.workflow || undefined,
    status: query.status || undefined,
    version: query.version === undefined ? undefined : String(query.version),
    from: query.since ? instantOf(query.since, now) : undefined,
    to: query.before ? instantOf(query.before, now) : undefined,
    minDuration: bounds?.min === undefined ? undefined : String(bounds.min),
    maxDuration: bounds?.max === undefined ? undefined : String(bounds.max),
    step: query.step || undefined,
    error: query.error || undefined,
    input: query.q || undefined,
  };
}

/** The order of the API for a query: nothing for the most recent first. */
export const apiOrder = (query: RunQuery) => ORDER_PARAMS[query.sort ?? "recent"];

/** The parameters of the API for a query, its spans read now: its conditions, then its order. */
export const apiParams = (query: RunQuery, now = Date.now()) => ({
  ...apiConditions(query, now),
  ...apiOrder(query),
});

/**
 * Whether a query asks what only revision 3 reads: several workflows or statuses, or more. Told as
 * the API would be asked: the default order, or a span that names no instant, asks nothing.
 */
export const needsRevision3 = (query: RunQuery) => readerNeedsRevision3(apiParams(query));

/**
 * The period a search of words gets when it names none (ADR 0018): without one, it reads the text
 * of every run, which a large base does not do within the 4 s of the admin API.
 */
export const TEXT_SEARCH_PERIOD = "7j";

/** Whether a query searches words: those of the input, or of an error. */
const searchesText = (query: RunQuery) => Boolean(query.q || query.error);

/**
 * The query the bar or a facet makes, with the default period when it starts a search of words
 * and names no period. Only then: a period taken away afterwards, or a link or a view that has
 * none, is read as it says, over every run.
 */
export function withTextPeriod(previous: RunQuery, next: RunQuery): RunQuery {
  if (!searchesText(next) || searchesText(previous) || next.since || next.before) {
    return next;
  }
  return { ...next, since: TEXT_SEARCH_PERIOD };
}

/**
 * Whether a query reads every run, with no period to bound it (ADR 0018): a search of words, or
 * an order by duration. What makes a failed read worth bounding.
 */
export const readsEveryRun = (query: RunQuery) =>
  !query.since &&
  !query.before &&
  (searchesText(query) || query.sort === "longest" || query.sort === "shortest");
