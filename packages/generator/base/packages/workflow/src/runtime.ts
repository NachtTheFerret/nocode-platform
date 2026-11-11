// What generated code uses next to the engine: custom blocks, the calls of a step, the responses.
import type { z } from "zod";

import type { StepInfo, WorkflowDb } from "./context";

/** What the function of a custom block receives. */
export interface BlockContext extends StepInfo {
  db: WorkflowDb;
}

/** A function written by hand, made a block of the editor by its schemas. */
export function defineBlock<Input extends z.ZodType, Output extends z.ZodType>(block: {
  name: string;
  input: Input;
  output: Output;
  run: (ctx: BlockContext, input: z.output<Input>) => Promise<z.input<Output>>;
}) {
  return {
    ...block,
    run: async (ctx: BlockContext, input: z.input<Input>) =>
      block.output.parse(await block.run(ctx, block.input.parse(input))) as z.output<Output>,
  };
}

export interface HttpRequest {
  method: string;
  url: string;
  headers?: Record<string, unknown>;
  body?: unknown;
}

export interface HttpResponse {
  status: number;
  // Whatever the service answers: the steps after it read what they expect.
  body: any;
}

const HTTP_TIMEOUT_MS = 30_000;

/** What a failure says of the answer of the service: enough for its reason. */
const ANSWER_SHOWN = 500;

/**
 * An address as the journal shows it: without its query, its fragment or its credentials, which
 * may hold a token. Never throws: it only describes.
 */
export function shownUrl(url: string): string {
  try {
    const { origin, pathname } = new URL(url);
    return origin + pathname;
  } catch {
    return String(url).replace(/[?#].*$/s, "");
  }
}

/** A call of a step: a status that is no success is a failure, for its retries. */
export async function httpRequest(request: HttpRequest, info: StepInfo): Promise<HttpResponse> {
  const headers: Record<string, string> = { "idempotency-key": info.idempotencyKey };
  if (request.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    if (value instanceof Date && Number.isNaN(value.getTime())) {
      // No text stands for it, and the journal never shows the headers: name the one at fault.
      throw new Error(`The header ${name} is an invalid date`);
    }
    // A value the run does not have is no header: "undefined" would reach the service as text.
    // A header is text: a number stays itself, a date is its ISO string, an object goes as JSON.
    if (value !== undefined && value !== null) {
      headers[name.toLowerCase()] =
        typeof value === "string"
          ? value
          : typeof value === "number" || typeof value === "bigint" || typeof value === "boolean"
            ? String(value)
            : value instanceof Date
              ? value.toISOString()
              : JSON.stringify(value);
    }
  }
  const response = await fetch(request.url, {
    method: request.method,
    headers,
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!response.ok) {
    // What the service says is the reason of the failure; and a body left unread keeps its
    // connection from serving the next attempt.
    const answer = (await response.text().catch(() => "")).trim().slice(0, ANSWER_SHOWN);
    throw new Error(
      `${request.method} ${shownUrl(request.url)} answered ${response.status}${answer ? `: ${answer}` : ""}`,
    );
  }
  const text = await response.text();
  // A 204, or a webhook that answers nothing: the service did the work.
  const isJson = response.headers.get("content-type")?.includes("json");
  return {
    status: response.status,
    body: isJson ? (text.trim() === "" ? null : JSON.parse(text)) : text,
  };
}

/** What a workflow gives, as JSON: a date becomes the ISO string the response schema expects. */
export function toResponse(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
