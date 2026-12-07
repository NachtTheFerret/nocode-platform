import { plain, quoted, tokensOf, wordIndex } from "#src/lib/query-words";

// The query of the Workflows page: what the address keeps, and the words its bar shows and reads,
// `application:api état:en-retard commande`. The bar, the menu of the applications and the
// filters by state write the same query.

/** What the address of the page says: which workflows, of which application, with which words. */
export interface WorkflowsSearch {
  show?: "failing" | "late" | "disabled" | undefined;
  app?: string | undefined;
  q?: string | undefined;
}

export type WorkflowState = NonNullable<WorkflowsSearch["show"]>;

/** The French key of each condition, as the bar writes it. */
const KEY_WORDS: Record<Exclude<keyof WorkflowsSearch, "q">, string> = {
  app: "application",
  show: "état",
};

/** The words a key of the bar completes to, in its order. */
export const WORKFLOW_BAR_KEYS = [KEY_WORDS.app, KEY_WORDS.show];

/** The states as the bar writes them, in French. */
export const STATE_WORDS: Record<WorkflowState, string> = {
  failing: "avec-échecs",
  late: "en-retard",
  disabled: "désactivé",
};

const KEYS = wordIndex(KEY_WORDS, { app: ["app"] });
const STATES = wordIndex(STATE_WORDS, { failing: ["échecs"], disabled: ["désactivés"] });

/** The query the words of the bar say, and what it could not read in them. */
export function parseWorkflowQuery(text: string) {
  const query: WorkflowsSearch = {};
  const problems: string[] = [];
  const words: string[] = [];
  for (const token of tokensOf(text)) {
    const key = token.key === undefined ? undefined : KEYS.get(plain(token.key));
    if (token.key !== undefined && key === undefined) {
      problems.push(`« ${token.key} » n'est pas un filtre : ${WORKFLOW_BAR_KEYS.join(", ")}.`);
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
    if (key === "app") {
      // An application the project does not hold says so in its menu, and lists nothing.
      query.app = value;
      continue;
    }
    const state = STATES.get(plain(value));
    if (state === undefined) {
      problems.push(`« ${value} » : un état parmi ${Object.values(STATE_WORDS).join(", ")}.`);
    } else {
      query.show = state;
    }
  }
  const q = words.join(" ").trim();
  if (q !== "") {
    query.q = q;
  }
  return { query, problems };
}

/** The words of the bar for a query, a condition each; then the words of the input, under `q`. */
export function workflowQueryParts(query: WorkflowsSearch) {
  const parts: { key: keyof WorkflowsSearch; text: string }[] = [];
  if (query.app) {
    parts.push({ key: "app", text: `${KEY_WORDS.app}:${quoted(query.app)}` });
  }
  if (query.show) {
    parts.push({ key: "show", text: `${KEY_WORDS.show}:${STATE_WORDS[query.show]}` });
  }
  if (query.q) {
    parts.push({ key: "q", text: query.q });
  }
  return parts;
}
