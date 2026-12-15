import { i18n } from "#src/i18n/i18n";
import { barWords, plain, quoted, tokensOf, wordIndex } from "#src/lib/query-words";

// The query of the Workflows page: what the address keeps, and the words its bar shows and reads,
// `application:api état:en-retard commande` (`application:api state:late order`). The bar, the menu of the applications and the
// filters by state write the same query.

/** What the address of the page says: which workflows, of which application, with which words. */
export interface WorkflowsSearch {
  show?: "failing" | "late" | "disabled" | undefined;
  app?: string | undefined;
  q?: string | undefined;
}

export type WorkflowState = NonNullable<WorkflowsSearch["show"]>;

/** What the key typed filters on, whichever language it is in. */
export const workflowKeyOf = wordIndex("workflowKeys");
const statesOf = wordIndex("workflowStates", { failing: ["échecs"], disabled: ["désactivés"] });

/** The query the words of the bar say, and what it could not read in them. */
export function parseWorkflowQuery(text: string) {
  const query: WorkflowsSearch = {};
  const problems: string[] = [];
  const words: string[] = [];
  for (const token of tokensOf(text)) {
    const key = token.key === undefined ? undefined : workflowKeyOf().get(plain(token.key));
    if (token.key !== undefined && key === undefined) {
      problems.push(
        i18n.t("query.notAFilter", {
          key: token.key,
          keys: Object.values(barWords("workflowKeys")).join(", "),
        }),
      );
      continue;
    }
    if (key === undefined) {
      words.push(token.value);
      continue;
    }
    const value = token.value.trim();
    if (value === "") {
      problems.push(i18n.t("query.valueExpected", { key: token.key }));
      continue;
    }
    if (key === "app") {
      // An application the project does not hold says so in its menu, and lists nothing.
      query.app = value;
      continue;
    }
    const state = statesOf().get(plain(value));
    if (state === undefined) {
      problems.push(
        i18n.t("query.notAState", {
          value,
          states: Object.values(barWords("workflowStates")).join(", "),
        }),
      );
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
  const keys = barWords("workflowKeys");
  const parts: { key: keyof WorkflowsSearch; text: string }[] = [];
  if (query.app) {
    parts.push({ key: "app", text: `${keys.app}:${quoted(query.app)}` });
  }
  if (query.show) {
    parts.push({ key: "show", text: `${keys.show}:${barWords("workflowStates")[query.show]}` });
  }
  if (query.q) {
    parts.push({ key: "q", text: query.q });
  }
  return parts;
}
