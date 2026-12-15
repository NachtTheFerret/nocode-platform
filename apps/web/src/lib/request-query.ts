import type { MergeRequest } from "#src/api/generated/api.schemas";
import { i18n } from "#src/i18n/i18n";
import { barWords, plain, quoted, tokensOf, wordIndex } from "#src/lib/query-words";

// The query of the page of the merge requests: what the address keeps, and the words its bar shows
// and reads, `state:open target:staging cart` (`état:ouverte cible:staging panier`). The bar, the
// menu of the targets and the filter by state write the same query.

/** What the address of the page says: the requests in which state, into which branch, with which words. */
export interface RequestsSearch {
  state?: MergeRequest["state"] | undefined;
  target?: string | undefined;
  q?: string | undefined;
}

/** What the key typed filters on, whichever language it is in. */
export const requestKeyOf = wordIndex("requestKeys");
const statesOf = wordIndex("requestStates");

/** The query the words of the bar say, and what it could not read in them. */
export function parseRequestQuery(text: string) {
  const query: RequestsSearch = {};
  const problems: string[] = [];
  const words: string[] = [];
  for (const token of tokensOf(text)) {
    const key = token.key === undefined ? undefined : requestKeyOf().get(plain(token.key));
    if (token.key !== undefined && key === undefined) {
      problems.push(
        i18n.t("query.notAFilter", {
          key: token.key,
          keys: Object.values(barWords("requestKeys")).join(", "),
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
    if (key === "target") {
      query.target = value;
      continue;
    }
    const state = statesOf().get(plain(value));
    if (state === undefined) {
      problems.push(
        i18n.t("query.notAState", {
          value,
          states: Object.values(barWords("requestStates")).join(", "),
        }),
      );
    } else {
      query.state = state;
    }
  }
  const q = words.join(" ").trim();
  if (q !== "") {
    query.q = q;
  }
  return { query, problems };
}

/** The words of the bar for a query, a condition each; then the words of the input, under `q`. */
export function requestQueryParts(query: RequestsSearch) {
  const keys = barWords("requestKeys");
  const parts: { key: keyof RequestsSearch; text: string }[] = [];
  if (query.state) {
    parts.push({ key: "state", text: `${keys.state}:${barWords("requestStates")[query.state]}` });
  }
  if (query.target) {
    parts.push({ key: "target", text: `${keys.target}:${quoted(query.target)}` });
  }
  if (query.q) {
    parts.push({ key: "q", text: query.q });
  }
  return parts;
}

/** Whether the query keeps a request: its words in its number, its title, its branches or its author. */
export function keepsRequest(query: RequestsSearch, request: MergeRequest) {
  const words = (query.q ?? "").trim().toLowerCase();
  return (
    (query.state === undefined || request.state === query.state) &&
    (query.target === undefined || request.target === query.target) &&
    (words === "" ||
      [
        `#${request.number}`,
        request.title,
        request.source,
        request.target,
        request.author.name,
      ].some((text) => text.toLowerCase().includes(words)))
  );
}
