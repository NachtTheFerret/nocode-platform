/**
 * The process that matches a search in the files of a branch for the executor (`runSearch`): a
 * regular expression of the user's can backtrack without end (`(a+)+$`), and only a process apart
 * can be stopped then. The executor, which serves every project, never matches one itself. One
 * search per process: it answers, then leaves.
 *
 * Its own Rspack entry (rspack.config.ts); from the sources Node runs it as it is, so it imports
 * only search.ts, which imports nothing.
 */
import { type SearchInput, type SearchOutput, searchFiles } from "#src/search";

/** What the process sends: what it found, or why it could not search. */
export type SearchAnswer = { found: SearchOutput } | { failed: string };

process.once("message", (input: SearchInput) => {
  let answer: SearchAnswer;
  try {
    answer = { found: searchFiles(input) };
  } catch (error) {
    answer = { failed: error instanceof Error ? error.message : String(error) };
  }
  process.send?.(answer, undefined, {}, () => process.disconnect?.());
});
