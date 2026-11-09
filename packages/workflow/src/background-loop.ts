/**
 * Work that runs now and again, one pass at a time. `kick` asks for a pass without waiting for
 * the next one; asked during a pass, it makes another one follow, as what it announces may have
 * come too late for the one under way.
 *
 * An outage is reported when it begins and when it ends, not at each pass: at one pass a second,
 * its warnings would bury everything else in the logs.
 */
export class BackgroundLoop {
  private readonly intervalMs: number;
  private readonly work: () => Promise<unknown>;
  private readonly onError: (error: unknown) => void;
  private readonly onRecovered: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private pass: Promise<void> | undefined;
  private again = false;
  private started = false;
  private failing = false;

  constructor(
    intervalMs: number,
    work: () => Promise<unknown>,
    onError: (error: unknown) => void,
    onRecovered?: () => void,
  ) {
    this.intervalMs = intervalMs;
    this.work = work;
    this.onError = onError;
    this.onRecovered = onRecovered;
  }

  start() {
    this.started = true;
    this.kick();
  }

  kick() {
    if (!this.started) {
      return;
    }
    if (this.pass) {
      this.again = true;
      return;
    }
    clearTimeout(this.timer);
    this.pass = this.run();
  }

  async stop() {
    this.started = false;
    clearTimeout(this.timer);
    await this.pass;
  }

  private async run() {
    do {
      this.again = false;
      await this.runPass();
    } while (this.again && this.started);
    this.pass = undefined;
    if (this.started) {
      this.timer = setTimeout(() => this.kick(), this.intervalMs);
    }
  }

  private async runPass() {
    try {
      await this.work();
    } catch (error) {
      if (!this.failing) {
        this.failing = true;
        this.onError(error);
      }
      return;
    }
    if (this.failing) {
      this.failing = false;
      this.onRecovered?.();
    }
  }
}
