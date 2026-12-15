import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { encode, type Json } from "./codec";
import type { EngineLogger } from "./engine";
import { WorkflowError } from "./errors";
import type { WorkflowDefinition } from "./registry";
import type { Store } from "./store";

/** A line of runs of a workflow, of which one goes at a time. */
export interface Turn {
  slug: string;
  value: string;
}

/** Longer, a value is named by its hash: Postgres indexes no text over 2.7 kB. */
const MAX_VALUE_LENGTH = 200;

/** How often a request whose turn it is not asks again, at first and at most. */
const ASK_AGAIN_MS = { first: 20, most: 250 };

/**
 * The line of a run with this input, as its schema gives it back; none for a workflow whose runs go
 * together. A value the input does not have is a value as another: its runs wait for each other,
 * as nothing says that they may go together.
 */
export function turnOf(workflow: WorkflowDefinition, input: unknown): Turn | undefined {
  const { slug, oneAtATime } = workflow;
  if (oneAtATime === undefined || oneAtATime === false) {
    return undefined;
  }
  if (oneAtATime === true) {
    return { slug, value: "" };
  }
  let value: Json | undefined = encode(input);
  for (const key of oneAtATime.split(".")) {
    value =
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.hasOwn(value, key)
        ? value[key]
        : undefined;
  }
  const text = JSON.stringify(value ?? null);
  return {
    slug,
    value:
      text.length > MAX_VALUE_LENGTH
        ? `sha256:${createHash("sha256").update(text).digest("hex")}`
        : text,
  };
}

/** The turn of a request: what its workflow does is refused once it may no longer be its turn. */
export interface HeldTurn {
  assertHeld(): void;
}

/**
 * The turns of the requests: a workflow run in a request has no run in Postgres, whose status
 * would say that it is over. It holds its turn for a time it renews, so that a process that dies
 * does not keep it.
 */
export class RequestTurns {
  private readonly store: Store;
  private readonly logger: EngineLogger;
  /** How long a turn outlives the process that held it. */
  private readonly leaseMs: number;
  /** How long a request waits for its turn: longer than a dead process keeps it. */
  private readonly waitMs: number;
  /**
   * When the last request of each line of this process is over. One request of a line asks
   * Postgres at a time: the others wait here, in their order, and take no connection.
   */
  private readonly lines = new Map<string, Promise<unknown>>();

  constructor(store: Store, logger: EngineLogger, times: { leaseMs: number; waitMs: number }) {
    this.store = store;
    this.logger = logger;
    this.leaseMs = times.leaseMs;
    this.waitMs = times.waitMs;
  }

  /** Runs `work` once it is its turn, or refuses with a 409 if it does not come in time. */
  async run<T>(turn: Turn, work: (held: HeldTurn) => Promise<T>): Promise<T> {
    const deadline = performance.now() + this.waitMs;
    const line = JSON.stringify([turn.slug, turn.value]);
    const before = this.lines.get(line);
    const mine = Promise.withResolvers<void>();
    // A request that gives up before its turn does not let the next one go before those ahead.
    const over = Promise.all([before, mine.promise]);
    this.lines.set(line, over);
    try {
      if (before) {
        await this.inTime(before, deadline);
      }
      const holder = randomUUID();
      const held = await this.take(turn, holder, deadline);
      try {
        return await work(held);
      } finally {
        await held.release();
      }
    } finally {
      mine.resolve();
      if (this.lines.get(line) === over) {
        this.lines.delete(line);
      }
    }
  }

  private async inTime(before: Promise<unknown>, deadline: number) {
    const giveUp = new AbortController();
    try {
      await Promise.race([
        before,
        delay(Math.max(0, deadline - performance.now()), undefined, {
          signal: giveUp.signal,
        }).then(() => {
          throw tooLong();
        }),
      ]);
    } finally {
      giveUp.abort();
    }
  }

  private async take(turn: Turn, holder: string, deadline: number) {
    let wait = ASK_AGAIN_MS.first;
    // Before the statement: the turn is held from a moment after it, by the clock of Postgres.
    let since = performance.now();
    while (!(await this.store.takeRequestTurn(turn, holder, this.leaseMs))) {
      if (performance.now() + wait > deadline) {
        throw tooLong();
      }
      await delay(wait);
      wait = Math.min(wait * 2, ASK_AGAIN_MS.most);
      since = performance.now();
    }
    let lost = false;
    const heartbeat = setInterval(
      () => {
        const renewing = performance.now();
        this.store.renewRequestTurn(turn, holder, this.leaseMs).then(
          (held) => {
            if (held) {
              since = renewing;
            } else {
              lost = true;
            }
          },
          (error: unknown) =>
            this.logger.warn({ err: error, ...turn }, "The turn of a request could not be renewed"),
        );
      },
      Math.floor(this.leaseMs / 3),
    );
    return {
      assertHeld: () => {
        if (lost || performance.now() - since > this.leaseMs) {
          throw new Error(
            `The turn of this request in ${turn.slug} was lost: another may run beside it`,
          );
        }
      },
      release: async () => {
        clearInterval(heartbeat);
        try {
          await this.store.releaseRequestTurn(turn, holder);
        } catch (error) {
          // It ends by itself at the end of its time: the answer of the workflow does not change.
          this.logger.warn(
            { err: error, ...turn },
            "The turn of a request could not be given back",
          );
        }
      },
    };
  }
}

/** In French, as the client of the app reads it. */
const tooLong = () =>
  new WorkflowError(409, "Une autre demande est déjà en cours : réessayez dans un instant.");
