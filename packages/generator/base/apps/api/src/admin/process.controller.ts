import { Controller, Get, Inject, Query, SerializeOptions, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { z } from "zod";

import { AdminKeyGuard } from "#src/admin/admin.guard";
import { LOG_LEVEL_NAMES, LOG_LIMITS, type LogTail } from "#src/admin/log-tail";
import { DURATION_BOUNDS, METRIC_WINDOW_NAMES, type Metrics } from "#src/admin/metrics";
import { INSTANCE } from "#src/instance";

/** What this process measures of itself, and the lines it wrote: see the admin module. */
export const PROCESS_METRICS = Symbol("PROCESS_METRICS");
export const PROCESS_LOGS = Symbol("PROCESS_LOGS");

const instant = z.iso.datetime({ offset: true });
/** Which process answers: behind a load balancer, each instance measures and logs its own. */
const instance = z.object({ id: z.string() });
/** A value by bucket, oldest first; none where nothing was measured. */
const series = z.array(z.number().nullable());
const counts = z.array(z.int());

const metricsQuery = z.object({
  window: z
    .enum(METRIC_WINDOW_NAMES)
    .default("1h")
    .meta({ description: "The last hour by minute, or the last 24 hours by hour" }),
});

const metricsResponse = z
  .object({
    instance,
    now: instant,
    startedAt: instant,
    window: z.enum(METRIC_WINDOW_NAMES),
    bucket: z.enum(["1m", "1h"]),
    /** Where each bucket starts. */
    buckets: z.array(instant),
    /** Where the measures start: the first bucket, or the start of the process if later. */
    from: instant,
    /** The bounds of the durations the percentiles are drawn from, in milliseconds. */
    durationBounds: z.array(z.number()),
    process: z.object({
      /** In megabytes, the highest of each bucket. */
      rss: series,
      heapUsed: series,
      /** The share of one core, the mean of each bucket. */
      cpu: series,
      /** The delay of the event loop in milliseconds: the mean of its median, the highest p99. */
      eventLoopP50: series,
      eventLoopP99: series,
      current: z.object({
        rss: z.number(),
        heapUsed: z.number(),
        cpu: z.number(),
        eventLoopP50: z.number(),
        eventLoopP99: z.number(),
      }),
    }),
    /** By route, the busiest first: `http.request.method` and `http.route` of OpenTelemetry. */
    routes: z.array(
      z.object({
        method: z.string(),
        route: z.string(),
        requests: counts,
        clientErrors: counts,
        serverErrors: counts,
        /** The 95th percentile of the durations of each bucket, in milliseconds. */
        p95: series,
        /** Over the whole window, in milliseconds. */
        durations: z.object({
          p50: z.number().nullable(),
          p95: z.number().nullable(),
          p99: z.number().nullable(),
        }),
      }),
    ),
    /** The requests that matched no route, by bucket. */
    unmatched: counts,
  })
  .meta({ id: "AdminMetrics" });

const logsQuery = z.object({
  after: z.coerce
    .number()
    .int()
    .min(0)
    .optional()
    .meta({ description: "The lines after this number: what came since the last read" }),
  level: z.enum(LOG_LEVEL_NAMES).optional().meta({ description: "From this level up" }),
  q: z.string().trim().max(200).optional().meta({ description: "Words of the line, in any case" }),
  traceId: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional()
    .meta({ description: "The lines of one trace: those of one request" }),
  runId: z.uuid().optional().meta({ description: "The lines that name this run" }),
  limit: z.coerce.number().int().min(1).max(LOG_LIMITS.read).default(200),
});

const logsResponse = z
  .object({
    instance,
    lines: z.array(
      z.object({
        seq: z.int(),
        time: z.string().nullable(),
        level: z.enum(LOG_LEVEL_NAMES).nullable(),
        message: z.string().nullable(),
        traceId: z.string().nullable(),
        runId: z.string().nullable(),
        /** The line as written: JSON, cut where it was too long. */
        text: z.string(),
        truncated: z.boolean(),
      }),
    ),
    /** The number of the oldest line still kept: a reader further behind lost lines. */
    first: z.int(),
    /** The number of the last line written: give it as `after` next time. */
    last: z.int(),
    limits: z.object({ lines: z.int(), bytes: z.int(), line: z.int() }),
  })
  .meta({ id: "AdminLogs" });

/**
 * Revision 9: what this process says of itself, in memory since it started, nothing kept past a
 * restart. The history of the logs is where the host or OpenTelemetry sends it.
 */
@ApiTags("admin")
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: "No key, or another one than ADMIN_API_KEY" })
@ApiNotFoundResponse({ description: "No ADMIN_API_KEY: closed" })
@UseGuards(AdminKeyGuard)
@Controller("admin/v1")
export class AdminProcessController {
  constructor(
    @Inject(PROCESS_METRICS) private readonly metrics: Metrics,
    @Inject(PROCESS_LOGS) private readonly logs: LogTail,
  ) {}

  /** Its memory, its processor and its event loop, and its HTTP requests by route. */
  @Get("metrics")
  @SerializeOptions({ schema: metricsResponse })
  @ApiOkResponse({ standardSchema: metricsResponse })
  adminReadMetrics(@Query({ schema: metricsQuery }) { window }: z.output<typeof metricsQuery>) {
    return {
      instance: { id: INSTANCE.id },
      durationBounds: DURATION_BOUNDS,
      ...this.metrics.read(window),
    };
  }

  /** The last lines of its log, oldest first, as it wrote them on its standard output. */
  @Get("logs")
  @SerializeOptions({ schema: logsResponse })
  @ApiOkResponse({ standardSchema: logsResponse })
  adminReadLogs(@Query({ schema: logsQuery }) query: z.output<typeof logsQuery>) {
    const { lines, bytes, line } = LOG_LIMITS;
    return {
      instance: { id: INSTANCE.id },
      ...this.logs.read(query),
      limits: { lines, bytes, line },
    };
  }
}
