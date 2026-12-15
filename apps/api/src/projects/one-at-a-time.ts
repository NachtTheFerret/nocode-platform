/**
 * Runs the actions of a project one after the other: each waits for the one before it to settle,
 * whatever its outcome, as the locks of the executor do. Two projects never wait for each other.
 * Kept in memory, the platform being one process: nobody waits with a connection to the database
 * in hand.
 */
export class OneAtATime {
  private readonly last = new Map<string, Promise<unknown>>();

  run<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    const before = this.last.get(projectId) ?? Promise.resolve();
    const result = before.then(action, action);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.last.set(projectId, tail);
    void tail.then(() => {
      if (this.last.get(projectId) === tail) this.last.delete(projectId);
    });
    return result;
  }
}
