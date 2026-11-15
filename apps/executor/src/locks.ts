/**
 * One action at a time per project: each waits for the one before it to settle, whatever its
 * outcome. Two projects never wait for each other.
 */
export class Locks {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, action: () => Promise<T>): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    const result = before.then(action, action);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  /** The number of projects with an action running or waiting. */
  get busy() {
    return this.tails.size;
  }
}
