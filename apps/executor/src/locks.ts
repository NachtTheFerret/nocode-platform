/** What waits or runs under a key. */
type Line = {
  /** Settles with the last action that runs alone or one at a time. */
  tail: Promise<unknown>;
  /** Settles with the last action that runs alone: what a read waits for. */
  alone: Promise<unknown>;
  /** The reads waiting or running. */
  reads: Set<Promise<unknown>>;
  /** How many actions wait or run. */
  pending: number;
};

/**
 * The order of the actions of each project, in the order they are asked. Two projects never wait
 * for each other, and a failed action holds nobody back.
 *
 * - `run`: one at a time, as what moves the branches of a project.
 * - `read`: beside every other, as what a page reads. It never waits for a push or a fetch, which
 *   last as long as the remote takes to answer.
 * - `alone`: after all that was asked before it, reads included, and before all that is asked
 *   after it: what makes the project, or deletes it.
 */
export class Locks {
  private readonly lines = new Map<string, Line>();

  run<T>(key: string, action: () => Promise<T>): Promise<T> {
    const line = this.line(key);
    const result = this.follow(key, line, [line.tail], action);
    line.tail = settled(result);
    return result;
  }

  read<T>(key: string, action: () => Promise<T>): Promise<T> {
    const line = this.line(key);
    const result = this.follow(key, line, [line.alone], action);
    const over = settled(result);
    line.reads.add(over);
    void over.then(() => line.reads.delete(over));
    return result;
  }

  alone<T>(key: string, action: () => Promise<T>): Promise<T> {
    const line = this.line(key);
    const result = this.follow(key, line, [line.tail, ...line.reads], action);
    line.tail = line.alone = settled(result);
    return result;
  }

  /** The number of projects with an action running or waiting. */
  get busy() {
    return this.lines.size;
  }

  private line(key: string) {
    let line = this.lines.get(key);
    if (!line) {
      line = { tail: Promise.resolve(), alone: Promise.resolve(), reads: new Set(), pending: 0 };
      this.lines.set(key, line);
    }
    return line;
  }

  /** Runs an action once those before it are over, and forgets the key after the last one. */
  private follow<T>(
    key: string,
    line: Line,
    before: Promise<unknown>[],
    action: () => Promise<T>,
  ): Promise<T> {
    line.pending += 1;
    const result = Promise.all(before).then(action);
    void settled(result).then(() => {
      line.pending -= 1;
      if (line.pending === 0) this.lines.delete(key);
    });
    return result;
  }
}

/** A promise that settles with another, and never fails. */
const settled = (result: Promise<unknown>) =>
  result.then(
    () => undefined,
    () => undefined,
  );
