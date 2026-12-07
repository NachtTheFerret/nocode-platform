// The writes of a file's draft, one after the other: a text typed while a save is on its way
// waits for it, and only the latest text waiting is sent. A discard goes the same way, never
// before a save sent earlier, which would bring the draft back once the discard is done.

/** Where the writes of a file's draft stand, as the editor says it. */
type DraftSaveState = { state: "idle" | "saving" | "saved" } | { state: "failed"; error: unknown };

/** A write of the draft: a save of a text, or the draft given up. */
type Job = () => Promise<unknown>;

interface Waiting {
  job: Job;
  kind: "save" | "discard" | "merge";
  /** Told once the job ran (true), or once a later one took its place before it ran (false). */
  settle?: (ran: boolean) => void;
  fail?: (error: unknown) => void;
}

const IDLE: DraftSaveState = { state: "idle" };
const SAVING: DraftSaveState = { state: "saving" };
const SAVED: DraftSaveState = { state: "saved" };

/**
 * The queue of a file's draft: one write at a time, the latest waiting in place of the others.
 * Its state says « saving » until it drains, then how the last write went.
 */
class DraftQueue {
  private waiting: Waiting | undefined;
  private running = false;
  private state: DraftSaveState = IDLE;
  private locked = false;
  private readonly listeners = new Set<() => void>();
  private readonly drained: (() => void)[] = [];

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      // Drained, and nobody shows it: the file opened again starts afresh. A merge on its way
      // keeps its lock: the file opened again takes no edit either.
      if (this.listeners.size === 0 && !this.running) this.state = IDLE;
    };
  };

  readonly read = () => this.state;

  /**
   * Resolves once no write is on its way nor waits, whichever way they went: a writer that reads
   * the draft then, to change it elsewhere than in its pane (a new element listed in its module),
   * reads the latest text, not one a save would then write over.
   */
  idle() {
    if (!this.running && this.waiting === undefined) return Promise.resolve();
    return new Promise<void>((resolve) => this.drained.push(resolve));
  }

  /** A merge is on its way: no pane of the file takes an edit, the one that merges or another. */
  readonly merging = () => this.locked;

  /**
   * Locks the draft for a merge, or frees it: whoever merges locks it before it reads what waits,
   * and frees it once the merged draft is in the cache, whether its pane is still there or not.
   */
  lock(on: boolean) {
    if (this.locked === on) return;
    this.locked = on;
    for (const listener of this.listeners) listener();
  }

  /** Saves the latest text with `job`, after the write on its way, in place of the text waiting. */
  save(job: Job) {
    this.push({ job, kind: "save" });
  }

  /**
   * Gives the draft up with `job`: the text waiting is dropped, and the discard goes after the
   * write on its way. True once it ran, false when a later save took its place; rejects with its
   * error.
   */
  giveUp(job: Job) {
    return new Promise<boolean>((settle, fail) => {
      this.push({ job, kind: "discard", settle, fail });
    });
  }

  /**
   * Merges the draft with `job`, after the write on its way and the save waiting, which goes
   * first: the server merges a draft that holds it. A save pushed while the server merges runs
   * after the merge, and would undo it: whoever merges holds the `lock` meanwhile, and no pane of
   * the file takes an edit, the one that asked or one opened again. True once it ran, false when a
   * later write took its place; rejects with its error, or with that of the save on its way when
   * it fails: the server would merge a draft without the text it held.
   */
  merge(job: Job) {
    const before = this.waiting?.kind === "save" ? this.waiting.job : undefined;
    return new Promise<boolean>((settle, fail) => {
      const merge = async () => {
        await before?.();
        await job();
      };
      this.push({ job: merge, kind: "merge", settle, fail });
    });
  }

  private push(next: Waiting) {
    this.waiting?.settle?.(false);
    this.waiting = next;
    this.set(SAVING);
    if (!this.running) void this.drain();
  }

  private async drain() {
    this.running = true;
    let outcome = IDLE;
    while (this.waiting !== undefined) {
      const { job, kind, settle, fail } = this.waiting;
      this.waiting = undefined;
      // A merge after a save that failed would drop the text it held: refused with its error.
      if (kind === "merge" && outcome.state === "failed") {
        fail?.(outcome.error);
        continue;
      }
      try {
        await job();
        // A draft given up is no draft saved: nothing to say of it.
        outcome = kind === "save" ? SAVED : IDLE;
        settle?.(true);
      } catch (error) {
        // A discard that fails says it to whoever asked for it.
        outcome = kind === "save" ? { state: "failed", error } : IDLE;
        fail?.(error);
      }
    }
    this.running = false;
    this.set(this.listeners.size > 0 ? outcome : IDLE);
    for (const resolve of this.drained.splice(0)) resolve();
  }

  private set(state: DraftSaveState) {
    if (state === this.state) return;
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

/** The queues of the drafts, by file: few, one per file written in the life of the page. */
const queues = new Map<string, DraftQueue>();

/**
 * The queue of the draft of a file of a branch: the same for whatever writes it, the editor's pane
 * or the Changements dialog, and for a pane that leaves the file while a save is on its way.
 */
export function draftQueue(projectId: string, branch: string, path: string) {
  const key = [projectId, branch, path].join("\u0000");
  let queue = queues.get(key);
  if (queue === undefined) {
    queue = new DraftQueue();
    queues.set(key, queue);
  }
  return queue;
}
