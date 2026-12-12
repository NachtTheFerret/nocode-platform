import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { DURATION_BOUNDS, Metrics, percentile, recordRequests } from "#src/admin/metrics";

const START = Date.parse("2026-12-12T10:00:00.000Z");
const MINUTE = 60_000;

/** Measures whose clock the test moves. */
function metricsAt(start = START) {
  const clock = { now: start };
  const metrics = new Metrics(new Date(start), () => clock.now);
  return { metrics, clock };
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

describe("the measures of the app", () => {
  it("counts the requests of a route by its declared path, with its errors", () => {
    const { metrics, clock } = metricsAt();
    clock.now += 30_000;
    metrics.record({ method: "GET", route: "/orders/:id", status: 200, duration: 12 });
    metrics.record({ method: "GET", route: "/orders/:id", status: 404, duration: 3 });
    metrics.record({ method: "GET", route: "/orders/:id", status: 503, duration: 40 });
    metrics.record({ method: "POST", route: "/orders", status: 201, duration: 80 });

    const { routes, buckets, bucket } = metrics.read("1h");

    expect([bucket, buckets.length, buckets.at(-1)]).toEqual([
      "1m",
      60,
      "2026-12-12T10:00:00.000Z",
    ]);
    const orders = routes.find((route) => route.route === "/orders/:id");
    expect(orders).toMatchObject({ method: "GET" });
    expect([
      orders?.requests.at(-1),
      orders?.clientErrors.at(-1),
      orders?.serverErrors.at(-1),
    ]).toEqual([3, 1, 1]);
    // The busiest first.
    expect(routes.map((route) => `${route.method} ${route.route}`)).toEqual([
      "GET /orders/:id",
      "POST /orders",
    ]);
  });

  it("counts the requests that matched no route apart", () => {
    const { metrics } = metricsAt();
    metrics.record({ method: "GET", route: null, status: 404, duration: 1 });
    metrics.record({ method: "GET", route: null, status: 404, duration: 1 });

    const { routes, unmatched } = metrics.read("1h");

    expect(routes).toEqual([]);
    expect(sum(unmatched)).toBe(2);
  });

  it("puts each request in the bucket of its minute and of its hour, and forgets the old ones", () => {
    const { metrics, clock } = metricsAt();
    metrics.record({ method: "GET", route: "/a", status: 200, duration: 1 });
    clock.now += 2 * MINUTE;
    metrics.record({ method: "GET", route: "/a", status: 200, duration: 1 });

    const hour = metrics.read("1h").routes[0]!;
    expect(hour.requests.slice(-3)).toEqual([1, 0, 1]);
    // Both in the same hour.
    expect(metrics.read("24h").routes[0]?.requests.at(-1)).toBe(2);

    clock.now += 61 * MINUTE;
    expect(metrics.read("1h").routes).toEqual([]);
    expect(sum(metrics.read("24h").routes[0]!.requests)).toBe(2);
  });

  it("draws the percentiles of the durations from their buckets", () => {
    const { metrics } = metricsAt();
    for (let index = 0; index < 90; index++) {
      metrics.record({ method: "GET", route: "/a", status: 200, duration: 20 });
    }
    for (let index = 0; index < 10; index++) {
      metrics.record({ method: "GET", route: "/a", status: 200, duration: 3000 });
    }

    const { durations, p95 } = metrics.read("1h").routes[0]!;

    // 90 of them between 10 and 25 ms, 10 between 2.5 and 5 s.
    expect(durations.p50).toBeGreaterThan(10);
    expect(durations.p50).toBeLessThanOrEqual(25);
    expect(durations.p95).toBeGreaterThan(2500);
    expect(durations.p95).toBeLessThanOrEqual(5000);
    expect(p95.at(-1)).toBe(durations.p95);
    expect(p95.at(-2)).toBeNull();
  });

  it("gives no percentile without a request, and the last bound past it", () => {
    const none = DURATION_BOUNDS.map(() => 0).concat(0);
    expect(percentile(none, 0.95)).toBeNull();
    const slow = DURATION_BOUNDS.map(() => 0).concat(5);
    expect(percentile(slow, 0.5)).toBe(DURATION_BOUNDS.at(-1));
  });

  it("samples its process in the current bucket, and says where it started measuring", () => {
    const { metrics, clock } = metricsAt(START + 30 * MINUTE);
    clock.now += MINUTE;
    metrics.sample();

    const { process: measured, from, startedAt } = metrics.read("1h");

    expect(measured.rss.at(-1)).toBeGreaterThan(0);
    expect(measured.heapUsed.at(-1)).toBeGreaterThan(0);
    expect(measured.cpu.at(-1)).toBeGreaterThanOrEqual(0);
    expect(measured.rss.at(-2)).toBeNull();
    expect(measured.current.rss).toBeGreaterThan(0);
    // It started half an hour into the window: its measures start there.
    expect([from, startedAt]).toEqual(["2026-12-12T10:30:00.000Z", "2026-12-12T10:30:00.000Z"]);
  });
});

type Route = { path: string; methods?: Record<string, boolean> };

/** A request of Express, which matched `route` when its response ends, or none. */
function exchange(url: string, route?: Route, baseUrl = "") {
  const response = Object.assign(new EventEmitter(), { statusCode: 200 });
  const request: { method: string; originalUrl: string; baseUrl: string; route?: Route } = {
    method: "GET",
    originalUrl: url,
    baseUrl,
  };
  return {
    request,
    response,
    end() {
      if (route) request.route = route;
      response.emit("close");
    },
  };
}

describe("recordRequests", () => {
  it("counts a request by the route it matched, once its response ends", () => {
    const { metrics } = metricsAt();
    const middleware = recordRequests(metrics);
    const call = exchange("/orders/12?email=a@b.c", { path: "/orders/:id" });
    let next = 0;

    middleware(call.request, call.response, () => next++);
    expect(metrics.read("1h").routes).toEqual([]);
    call.end();

    expect(next).toBe(1);
    expect(metrics.read("1h").routes.map((route) => [route.method, route.route])).toEqual([
      ["GET", "/orders/:id"],
    ]);
  });

  it("leaves the health checks and the admin API out", () => {
    const { metrics } = metricsAt();
    const middleware = recordRequests(metrics);
    for (const url of ["/health", "/admin/v1/metrics", "/admin/v1/logs?after=3"]) {
      const call = exchange(url, { path: url.split("?")[0]! });
      middleware(call.request, call.response, () => {});
      call.end();
    }

    const { routes, unmatched } = metrics.read("1h");
    expect([routes, sum(unmatched)]).toEqual([[], 0]);
  });

  it("counts a request that matched no route apart", () => {
    const { metrics } = metricsAt();
    const middleware = recordRequests(metrics);
    const call = exchange("/wp-login.php");
    middleware(call.request, call.response, () => {});
    call.end();
    // Only the route of a middleware of all methods, as Nest mounts that of the log.
    const logged = exchange("/wp-admin", {
      path: "/{*splat}",
      methods: { acl: true, bind: true, get: true, post: true },
    });
    middleware(logged.request, logged.response, () => {});
    logged.end();

    expect(metrics.read("1h").routes).toEqual([]);
    expect(sum(metrics.read("1h").unmatched)).toBe(2);
  });

  it("prefixes the route with the path of its router", () => {
    const { metrics } = metricsAt();
    const call = exchange("/v2/orders/3", { path: "/orders/:id", methods: { get: true } }, "/v2");
    recordRequests(metrics)(call.request, call.response, () => {});
    call.end();

    expect(metrics.read("1h").routes.map((route) => route.route)).toEqual(["/v2/orders/:id"]);
  });
});
