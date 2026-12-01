/**
 * The one change that turns `before` into `after`: what lies between their common start and their
 * common end. A text set again mostly differs in a few characters (the clock of a run, a line
 * merged), and what the change does not touch keeps its folds and its selection.
 */
export function changeBetween(before: string, after: string) {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before.charCodeAt(start) === after.charCodeAt(start)) {
    start += 1;
  }
  let end = 0;
  while (
    end < shortest - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  ) {
    end += 1;
  }
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}
