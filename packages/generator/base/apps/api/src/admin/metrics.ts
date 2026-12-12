import { monitorEventLoopDelay } from "node:perf_hooks";

import { INSTANCE } from "#src/instance";

/**
 * What the app measures of itself, in memory, for the admin API (revision 9): its process each
 * minute, and its HTTP requests by route. Nothing is kept past a restart; several instances each
 * answer for themselves.
 */

/**
 * The bounds of the durations, in milliseconds: those OpenTelemetry advises for
 * `http.server.request.duration` (0.005 s to 10 s). A request counts in the first bucket it fits,
 * or past the last one.
 */
export const DURATION_BOUNDS = [
  5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10_000,
];

const MINUTE = 60_000;
const HOUR = 3_600_000;
/**
 * How often the delay of the event loop is taken, in milliseconds. Its histogram counts the time
 * between two turns of its timer, this interval included: it is taken off, so that an idle loop
 * reads about 0 (the clock of Windows, by steps of 15.6 ms, still adds a few milliseconds).
 */
const LOOP_RESOLUTION = 10;

/** The windows of a read: the last hour by minute, the last 24 hours by hour. */
export const METRIC_WINDOWS = {
  "1h": { bucket: "1m", size: MINUTE, count: 60 },
  "24h": { bucket: "1h", size: HOUR, count: 24 },
} as const;
export type MetricWindow = keyof typeof METRIC_WINDOWS;
export const METRIC_WINDOW_NAMES = Object.keys(METRIC_WINDOWS) as [MetricWindow, ...MetricWindow[]];

/** Paths that measure nothing: Docker's health checks and the admin API, called all the time. */
export function measured(path: string) {
  return !(path === "/health" || path.startsWith("/admin/"));
}

interface RouteCounts {
  requests: number;
  clientErrors: number;
  serverErrors: number;
  /** A count by bucket of DURATION_BOUNDS, and one past the last. */
  durations: number[];
}

interface ProcessSample {
  rss: number;
  heapUsed: number;
  /** The share of one core the process used since the sample before. */
  cpu: number;
  /** The delay of the event loop since the sample before, in milliseconds: its p50 and p99. */
  eventLoopP50: number;
  eventLoopP99: number;
}

interface Bucket {
  start: number;
  routes: Map<string, RouteCounts>;
  /** Requests that matched no route: a robot that tries addresses adds no line. */
  unmatched: number;
  samples: ProcessSample[];
}

const emptyDurations = () => DURATION_BOUNDS.map(() => 0).concat(0);
const emptyBucket = (start: number): Bucket => ({
  start,
  routes: new Map(),
  unmatched: 0,
  samples: [],
});

/** The buckets of one size, the current one last, those older than `count` dropped. */
class Buckets {
  #buckets: Bucket[] = [];

  constructor(
    readonly size: number,
    readonly count: number,
  ) {}

  at(now: number) {
    const start = Math.floor(now / this.size) * this.size;
    let last = this.#buckets.at(-1);
    if (!last || last.start !== start) {
      last = emptyBucket(start);
      this.#buckets.push(last);
      const oldest = start - (this.count - 1) * this.size;
      this.#buckets = this.#buckets.filter((bucket) => bucket.start >= oldest);
    }
    return last;
  }

  /** The `count` buckets that end with the one of `now`, oldest first: empty ones where none. */
  window(now: number): Bucket[] {
    const current = Math.floor(now / this.size) * this.size;
    const byStart = new Map(this.#buckets.map((bucket) => [bucket.start, bucket]));
    return Array.from({ length: this.count }, (_, index) => {
      const start = current - (this.count - 1 - index) * this.size;
      return byStart.get(start) ?? emptyBucket(start);
    });
  }
}

/**
 * A percentile of the durations counted by bucket, interpolated in its bucket; past the last
 * bound, the last bound. None without a request.
 */
export function percentile(durations: number[], p: number) {
  const total = durations.reduce((sum, n) => sum + n, 0);
  if (total === 0) return null;
  const rank = p * total;
  let seen = 0;
  for (const [index, count] of durations.entries()) {
    if (count > 0 && seen + count >= rank) {
      const upper = DURATION_BOUNDS[index];
      if (upper === undefined) return DURATION_BOUNDS.at(-1)!;
      const lower = DURATION_BOUNDS[index - 1] ?? 0;
      return Math.round((lower + ((rank - seen) / count) * (upper - lower)) * 10) / 10;
    }
    seen += count;
  }
  return DURATION_BOUNDS.at(-1)!;
}

const mean = (values: number[]) =>
  values.length === 0 ? null : values.reduce((sum, n) => sum + n, 0) / values.length;
const max = (values: number[]) => (values.length === 0 ? null : Math.max(...values));
const MB = 1024 * 1024;

export interface Request {
  method: string;
  /** Its route as declared, `/orders/:id`; none when it matched no route. */
  route: string | null;
  status: number;
  /** How long it took, in milliseconds. */
  duration: number;
}

export class Metrics {
  readonly #minutes = new Buckets(MINUTE, METRIC_WINDOWS["1h"].count);
  readonly #hours = new Buckets(HOUR, METRIC_WINDOWS["24h"].count);
  readonly #loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION });
  #cpu = process.cpuUsage();
  #cpuAt = performance.now();
  #timer: NodeJS.Timeout | undefined;

  constructor(
    readonly startedAt: Date,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Samples the process each minute, without keeping it alive. */
  start() {
    if (this.#timer) return;
    this.#loop.enable();
    this.#timer = setInterval(() => this.sample(), MINUTE);
    this.#timer.unref();
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#loop.disable();
  }

  record({ method, route, status, duration }: Request) {
    const now = this.clock();
    for (const bucket of [this.#minutes.at(now), this.#hours.at(now)]) {
      if (route === null) {
        bucket.unmatched += 1;
        continue;
      }
      const key = `${method} ${route}`;
      let counts = bucket.routes.get(key);
      if (!counts) {
        counts = { requests: 0, clientErrors: 0, serverErrors: 0, durations: emptyDurations() };
        bucket.routes.set(key, counts);
      }
      counts.requests += 1;
      if (status >= 500) counts.serverErrors += 1;
      else if (status >= 400) counts.clientErrors += 1;
      const index = DURATION_BOUNDS.findIndex((bound) => duration <= bound);
      counts.durations[index === -1 ? DURATION_BOUNDS.length : index]! += 1;
    }
  }

  /** What the process uses now, and since the sample before; the next sample starts from here. */
  #measure(): ProcessSample {
    const memory = process.memoryUsage();
    const elapsed = performance.now() - this.#cpuAt;
    const cpu = process.cpuUsage(this.#cpu);
    // In nanoseconds; none measured yet right after a reset.
    const delay = (p: number) =>
      this.#loop.count > 0 ? Math.max(0, this.#loop.percentile(p) / 1e6 - LOOP_RESOLUTION) : 0;
    return {
      rss: memory.rss,
      heapUsed: memory.heapUsed,
      cpu: elapsed > 0 ? (cpu.user + cpu.system) / 1000 / elapsed : 0,
      eventLoopP50: delay(50),
      eventLoopP99: delay(99),
    };
  }

  sample() {
    const now = this.clock();
    const sample = this.#measure();
    this.#cpu = process.cpuUsage();
    this.#cpuAt = performance.now();
    this.#loop.reset();
    this.#minutes.at(now).samples.push(sample);
    this.#hours.at(now).samples.push(sample);
  }

  /** A window of the measures, by bucket, oldest first, the current one last. */
  read(window: MetricWindow) {
    const now = this.clock();
    const { bucket } = METRIC_WINDOWS[window];
    const buckets = (window === "1h" ? this.#minutes : this.#hours).window(now);
    const keys = new Set(buckets.flatMap((item) => [...item.routes.keys()]));
    const routes = [...keys].map((key) => {
      const [method, ...rest] = key.split(" ");
      const counts = buckets.map((item) => item.routes.get(key));
      const all = emptyDurations();
      for (const item of counts) item?.durations.forEach((n, index) => (all[index]! += n));
      const requests = counts.map((item) => item?.requests ?? 0);
      return {
        method: method!,
        route: rest.join(" "),
        requests,
        clientErrors: counts.map((item) => item?.clientErrors ?? 0),
        serverErrors: counts.map((item) => item?.serverErrors ?? 0),
        p95: counts.map((item) => (item ? percentile(item.durations, 0.95) : null)),
        durations: {
          p50: percentile(all, 0.5),
          p95: percentile(all, 0.95),
          p99: percentile(all, 0.99),
        },
      };
    });
    const total = (route: { requests: number[] }) => route.requests.reduce((sum, n) => sum + n, 0);
    routes.sort((a, b) => total(b) - total(a) || a.route.localeCompare(b.route));
    // An hour is its minutes: the mean of the processor and of the median delay, the highest of the
    // memory and of the p99.
    const of = (
      pick: (sample: ProcessSample) => number,
      combine: (values: number[]) => number | null,
    ) =>
      buckets.map((item) => {
        const value = combine(item.samples.map(pick));
        return value === null ? null : Math.round(value * 1000) / 1000;
      });
    const live = this.#measure();
    return {
      now: new Date(now).toISOString(),
      startedAt: this.startedAt.toISOString(),
      window,
      bucket,
      buckets: buckets.map((item) => new Date(item.start).toISOString()),
      // Whether the first bucket began before the process: it counts from the start only.
      from: new Date(Math.max(buckets[0]!.start, this.startedAt.getTime())).toISOString(),
      process: {
        rss: of((sample) => sample.rss / MB, max),
        heapUsed: of((sample) => sample.heapUsed / MB, max),
        cpu: of((sample) => sample.cpu, mean),
        eventLoopP50: of((sample) => sample.eventLoopP50, mean),
        eventLoopP99: of((sample) => sample.eventLoopP99, max),
        current: {
          rss: Math.round((live.rss / MB) * 10) / 10,
          heapUsed: Math.round((live.heapUsed / MB) * 10) / 10,
          cpu: Math.round(live.cpu * 1000) / 1000,
          eventLoopP50: Math.round(live.eventLoopP50 * 10) / 10,
          eventLoopP99: Math.round(live.eventLoopP99 * 10) / 10,
        },
      },
      routes,
      unmatched: buckets.map((item) => item.unmatched),
    };
  }
}

/** The measures of this process, from its start. */
export const METRICS = new Metrics(INSTANCE.startedAt);

type Req = {
  method: string;
  originalUrl?: string;
  url?: string;
  baseUrl?: string;
  route?: { path?: unknown; methods?: Record<string, boolean> };
};
type Res = { statusCode: number; once(event: "close", listener: () => void): unknown };

/**
 * An Express middleware that counts each request by its route, when its response ends: the route
 * as declared (`/orders/:id`), which Express gives once it matched one. Nest mounts a middleware
 * of all methods as a route too (nestjs-pino's `/{*splat}`), which Express makes of one layer by
 * method; a route of a controller serves one. A request that matched only a route of several
 * methods matched none of the app: an `@All()` route of a controller would count as none too.
 */
export function recordRequests(metrics: Metrics = METRICS) {
  return (request: Req, response: Res, next: () => void) => {
    const path = (request.originalUrl ?? request.url ?? "").split("?")[0]!;
    if (!measured(path)) return next();
    const started = performance.now();
    response.once("close", () => {
      const methods = Object.keys(request.route?.methods ?? {});
      const declared = methods.length > 1 ? undefined : request.route?.path;
      metrics.record({
        method: request.method,
        route: typeof declared === "string" ? `${request.baseUrl ?? ""}${declared}` : null,
        status: response.statusCode,
        duration: performance.now() - started,
      });
    });
    next();
  };
}
