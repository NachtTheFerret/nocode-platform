import pino, { type DestinationStream } from "pino";

/**
 * The last lines of the log, kept in memory for the admin API (revision 9): the history stays where
 * the host or OpenTelemetry sends it, this is only its end.
 */
export const LOG_LIMITS = {
  /** Lines kept, the oldest dropped first. */
  lines: 2000,
  /** Bytes kept, whichever limit comes first. */
  bytes: 1024 * 1024,
  /** A longer line is cut there. */
  line: 8 * 1024,
  /** At most this many lines in an answer. */
  read: 500,
} as const;

/** pino's levels, by their number. */
export const LOG_LEVELS = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
} as const;
export type LogLevel = keyof typeof LOG_LEVELS;
export const LOG_LEVEL_NAMES = Object.keys(LOG_LEVELS) as [LogLevel, ...LogLevel[]];

export interface LogLine {
  /** Its number: each line gets the next one, from 1 at the start of the process. */
  seq: number;
  time: string | null;
  level: LogLevel | null;
  message: string | null;
  /** The trace it was written in (OpenTelemetry's `trace_id`): the lines of one request. */
  traceId: string | null;
  /** The run it speaks of, for the lines of the engine that say it. */
  runId: string | null;
  /** The line as written, JSON, cut at LOG_LIMITS.line. */
  text: string;
  truncated: boolean;
}

export interface LogQuery {
  /** The lines after this number: what came since the last read. */
  after?: number | undefined;
  /** From this level up. */
  level?: LogLevel | undefined;
  /** Words of the line, in any case. */
  q?: string | undefined;
  traceId?: string | undefined;
  runId?: string | undefined;
  limit?: number | undefined;
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

function levelOf(value: unknown): LogLevel | null {
  if (typeof value === "string" && value in LOG_LEVELS) {
    return value as LogLevel;
  }
  if (typeof value !== "number") {
    return null;
  }
  // The highest named level at or under the number: a custom level falls on its neighbour.
  let found: LogLevel | null = null;
  for (const name of LOG_LEVEL_NAMES) {
    if (LOG_LEVELS[name] <= value) found = name;
  }
  return found;
}

function timeOf(value: unknown) {
  if (typeof value === "string") return value;
  return typeof value === "number" ? new Date(value).toISOString() : null;
}

/** A destination of pino: it takes each line it writes. */
export class LogTail {
  #lines: { line: LogLine; bytes: number }[] = [];
  #bytes = 0;
  #seq = 0;

  constructor(
    private readonly limits: { lines: number; bytes: number; line: number } = LOG_LIMITS,
  ) {}

  /** pino writes one line a call, ended by a newline. */
  write(chunk: string) {
    for (const raw of chunk.split("\n")) {
      if (raw !== "") this.#add(raw);
    }
  }

  #add(raw: string) {
    let record: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object") record = parsed as Record<string, unknown>;
    } catch {
      // Not JSON: something wrote to the log without pino. Kept as text.
    }
    // Read whole, then cut: a cut line keeps its level, its time, its trace and its run.
    const truncated = raw.length > this.limits.line;
    const kept = truncated ? raw.slice(0, this.limits.line) : raw;
    const bytes = Buffer.byteLength(kept);
    this.#lines.push({
      line: {
        seq: ++this.#seq,
        time: timeOf(record.time),
        level: levelOf(record.level),
        message: messageOf(record)?.slice(0, this.limits.line) ?? null,
        traceId: text(record.trace_id),
        runId: text(record.runId),
        text: kept,
        truncated,
      },
      bytes,
    });
    this.#bytes += bytes;
    while (this.#lines.length > this.limits.lines || this.#bytes > this.limits.bytes) {
      this.#bytes -= this.#lines.shift()!.bytes;
    }
  }

  /**
   * The last lines that match, oldest first; `last` is the number of the last line written, to
   * read what comes after it next time, and `first` that of the oldest still kept: a reader
   * further behind lost the lines in between.
   */
  read({ after = 0, level, q, traceId, runId, limit = 200 }: LogQuery = {}) {
    const words = q?.trim().toLowerCase();
    const floor = level === undefined ? undefined : LOG_LEVELS[level];
    const found = this.#lines
      .map((kept) => kept.line)
      .filter(
        (line) =>
          line.seq > after &&
          (floor === undefined || (line.level !== null && LOG_LEVELS[line.level] >= floor)) &&
          (!words || line.text.toLowerCase().includes(words)) &&
          (traceId === undefined || line.traceId === traceId) &&
          (runId === undefined || line.runId === runId),
      );
    return {
      lines: found.slice(-Math.min(limit, LOG_LIMITS.read)),
      first: this.#lines[0]?.line.seq ?? this.#seq + 1,
      last: this.#seq,
    };
  }
}

/** The lines of this process: the logger writes them, the admin API reads them. */
export const LOG_TAIL = new LogTail();

/**
 * Where pino writes: the standard output, as ever (the host collects it, twelve-factor), and the
 * tail. Each at every level: the logger's own level decides what is written.
 */
export function logDestination(tail: LogTail = LOG_TAIL): DestinationStream {
  return pino.multistream([
    { level: "trace", stream: pino.destination(1) },
    { level: "trace", stream: tail },
  ]);
}

/**
 * What a line says: its message, or that of its error when it goes on with what caused the error,
 * as pino writes it (« fetch failed: getaddrinfo ENOTFOUND … »). The cause is otherwise only in
 * the line opened (test of 2026-12-13, J21).
 */
function messageOf(record: Record<string, unknown>): string | null {
  const message = text(record.msg);
  const ofError = text((record.err as { message?: unknown } | null | undefined)?.message);
  if (ofError === null) return message;
  if (!message) return ofError;
  return ofError.startsWith(message) ? ofError : message;
}
