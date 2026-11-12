import type { RunStatus } from "@repo/schemas";

// The query of the list of runs (ADR 0018): what the address keeps, a parameter per condition, and
// the words the query bar shows and reads, `statut:échoué workflow:ship-order depuis:24h dupont`.
// The facets and the bar write the same query.

/** How the runs are sorted: the most recent first (by default), the oldest, the longest, the shortest. */
export const RUN_ORDERS = ["recent", "oldest", "longest", "shortest"] as const;
export type RunOrder = (typeof RUN_ORDERS)[number];

/** How the page is sorted, in a few words. */
export const ORDER_SAID: Record<RunOrder, string> = {
  recent: "du plus récent au plus ancien",
  oldest: "du plus ancien au plus récent",
  longest: "du plus long au plus court",
  shortest: "du plus court au plus long",
};

/** The conditions of the list, as the address keeps them. */
export interface RunQuery {
  /** Slugs, with commas. */
  workflow?: string | undefined;
  /** Statuses, with commas. */
  status?: string | undefined;
  version?: number | undefined;
  /** A span back from now (`30m`, `24h`, `7j`) or a date (`2026-11-01`). */
  since?: string | undefined;
  /** The same: started before it. */
  before?: string | undefined;
  /** `>5s`, `<1m`, `2s..10s`. */
  duration?: string | undefined;
  step?: string | undefined;
  error?: string | undefined;
  /** Words of the input. */
  q?: string | undefined;
  sort?: RunOrder | undefined;
}

/** The conditions only revision 3 reads, by their name in the address. */
export const REVISION_3_KEYS = [
  "version",
  "since",
  "before",
  "duration",
  "step",
  "error",
  "q",
  "sort",
] as const;

/** The statuses as the bar writes them, in French. */
export const STATUS_WORDS: Record<RunStatus, string> = {
  pending: "en-file",
  running: "en-cours",
  sleeping: "en-sommeil",
  waiting: "en-attente",
  paused: "en-pause",
  completed: "terminé",
  failed: "échoué",
  cancelled: "annulé",
};

const ORDER_WORDS: Record<RunOrder, string> = {
  recent: "récent",
  oldest: "ancien",
  longest: "long",
  shortest: "court",
};

/** The keys of the bar, in French, and the names it also reads. */
const KEYS: Record<string, keyof RunQuery> = {
  statut: "status",
  status: "status",
  workflow: "workflow",
  wf: "workflow",
  version: "version",
  v: "version",
  depuis: "since",
  since: "since",
  avant: "before",
  before: "before",
  durée: "duration",
  duree: "duration",
  duration: "duration",
  étape: "step",
  etape: "step",
  step: "step",
  erreur: "error",
  error: "error",
  tri: "sort",
  sort: "sort",
};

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

const plain = (word: string) =>
  word
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

const STATUS_BY_WORD = new Map<string, RunStatus>(
  (Object.entries(STATUS_WORDS) as [RunStatus, string][]).flatMap(([status, word]) => [
    [plain(word), status],
    [status, status],
  ]),
);
const ORDER_BY_WORD = new Map<string, RunOrder>([
  ...(Object.entries(ORDER_WORDS) as [RunOrder, string][]).map(
    ([order, word]) => [plain(word), order] as const,
  ),
  ...RUN_ORDERS.map((order) => [order, order] as const),
]);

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

/** The pieces of a query: `key:value`, `key:"two words"`, words, `"words in quotes"`. */
function tokensOf(text: string) {
  const tokens: { key?: string; value: string }[] = [];
  const pattern = /(?:([\p{L}]+):)?(?:"([^"]*)"|(\S+))/gu;
  for (const match of text.matchAll(pattern)) {
    const value = match[2] ?? match[3] ?? "";
    tokens.push(match[1] === undefined ? { value } : { key: match[1], value });
  }
  return tokens;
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
    const key = token.key === undefined ? undefined : KEYS[plain(token.key)];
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
            `« ${value} » : des statuts parmi ${Object.values(STATUS_WORDS)
              .filter((word) => word !== STATUS_WORDS.paused)
              .join(", ")}.`,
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

/** A value of the bar, in quotes when it holds a space or a quote. */
const quoted = (value: string) => (/[\s"]/.test(value) ? `"${value.replaceAll('"', "")}"` : value);

/** The words of the bar for a query: each condition by its French key, then the words of the input. */
export function queryText(query: RunQuery) {
  const parts: string[] = [];
  if (query.status) {
    const words = query.status
      .split(",")
      .map((status) => STATUS_WORDS[status as RunStatus] ?? status);
    parts.push(`${KEY_WORDS.status}:${words.join(",")}`);
  }
  if (query.workflow) {
    parts.push(`${KEY_WORDS.workflow}:${query.workflow}`);
  }
  if (query.version !== undefined) {
    parts.push(`${KEY_WORDS.version}:${query.version}`);
  }
  for (const key of ["since", "before", "duration", "step", "error"] as const) {
    const value = query[key];
    if (value) {
      parts.push(`${KEY_WORDS[key]}:${quoted(value)}`);
    }
  }
  if (query.sort && query.sort !== "recent") {
    parts.push(`${KEY_WORDS.sort}:${ORDER_WORDS[query.sort]}`);
  }
  if (query.q) {
    parts.push(query.q);
  }
  return parts.join(" ");
}

/** Whether a query asks anything at all. */
export const isFiltered = (query: RunQuery) =>
  (Object.keys(query) as (keyof RunQuery)[]).some((key) => query[key] !== undefined);

/** Whether a query asks what only revision 3 reads: several workflows or statuses, or more. */
export const needsRevision3 = (query: RunQuery) =>
  REVISION_3_KEYS.some((key) => query[key] !== undefined) ||
  (query.workflow ?? "").includes(",") ||
  (query.status ?? "").includes(",");

/** The parameters of the API for a query, its spans read now. */
export function apiParams(query: RunQuery, now = Date.now()) {
  const bounds = query.duration ? durationBounds(query.duration) : undefined;
  const order =
    query.sort === "oldest"
      ? { sort: "createdAt" as const, order: "asc" as const }
      : query.sort === "longest"
        ? { sort: "duration" as const, order: "desc" as const }
        : query.sort === "shortest"
          ? { sort: "duration" as const, order: "asc" as const }
          : {};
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
    ...order,
  };
}
