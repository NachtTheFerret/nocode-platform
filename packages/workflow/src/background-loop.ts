/**
 * Work that runs now and again, one pass at a time. `kick` asks for a pass without waiting for
 * the next one; asked during a pass, it makes another one follow, as what it announces may have
 * come too late for the one under way.
 */
export class BackgroundLoop {
  private readonly intervalMs: number;
  private readonly work: () => Promise<void>;
  private readonly onError: (error: unknown) => void;
  private timer: NodeJS.Timeout | undefined;
  private pass: Promise<void> | undefined;
  private again = false;
  private started = false;

  constructor(intervalMs: number, work: () => Promise<void>, onError: (error: unknown) => void) {
    this.intervalMs = intervalMs;
    this.work = work;
    this.onError = onError;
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
      try {
        await this.work();
      } catch (error) {
        this.onError(error);
      }
    } while (this.again && this.started);
    this.pass = undefined;
    if (this.started) {
      this.timer = setTimeout(() => this.kick(), this.intervalMs);
    }
  }
}
