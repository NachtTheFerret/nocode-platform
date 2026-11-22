// What generated code uses next to the engine: custom blocks, the calls of a step, the responses.
import type { z } from "zod";

import type { StepInfo, WorkflowDb } from "./context";
import { stepInfo } from "./steps";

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

/** What a failure says of the answer of the service: enough for its reason, in characters. */
const ANSWER_SHOWN = 500;

/**
 * What is read of it at most: one character more than it shows, of one code point, 4 bytes each at
 * most. Text of one code point a character shows its ANSWER_SHOWN characters whole, or all of an
 * answer that ends sooner; a script of several (combining marks, emoji sequences) shows fewer.
 */
const ANSWER_READ = (ANSWER_SHOWN + 1) * 4;

/** Characters as a reader counts them: an emoji and its skin tone are one. */
const graphemes = new Intl.Segmenter();

const charactersOf = (text: string) =>
  Array.from(graphemes.segment(text), ({ segment }) => segment);

/**
 * The start of a refused answer, as its failure shows it: read as far as ANSWER_SHOWN characters
 * go and no further, since a service may answer megabytes, or never end; then the rest is let go,
 * which frees the connection (an answer read to its end keeps it for the next attempt). A
 * character cut by a chunk or by the end of the read is left out whole: never a replacement
 * character, nor half of an emoji. An answer that breaks off says what it said so far, to its last
 * character.
 */
async function answerStart(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    return "";
  }
  const decoder = new TextDecoder();
  let text = "";
  let left = ANSWER_READ;
  let ended = false;
  try {
    // One character more than it shows, counted as it shows them (without the spaces around): the
    // last one shown is then whole.
    while (left > 0 && charactersOf(text.trim()).length <= ANSWER_SHOWN) {
      const { done, value } = await reader.read();
      if (done) {
        text += decoder.decode();
        ended = true;
        break;
      }
      const bytes = value.subarray(0, left);
      left -= bytes.length;
      // A sequence cut by the chunk waits in the decoder for the rest of its bytes.
      text += decoder.decode(bytes, { stream: true });
    }
  } catch {
    // Broken off (the connection, the delay): what came is all there is.
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const characters = charactersOf(text.trimStart());
  // Stopped by the bytes it reads at most, short of the end, the last character read may go on in
  // the bytes left unread. Stopped by the characters, the one more makes the last shown whole.
  if (left === 0 && !ended) {
    characters.pop();
  }
  return characters.slice(0, ANSWER_SHOWN).join("").trimEnd();
}

/** What a success may answer at most, in bytes: the worker holds all of it in memory. */
const SUCCESS_READ = 8 * 1024 * 1024;

/**
 * The body of a success, read no further than SUCCESS_READ: past it, the rest is let go, which
 * frees the connection, and the call fails. A length announced over it fails before any read,
 * unless the body is encoded, as the length is then that of the encoded bytes. An answer that
 * breaks off fails the call: what came of it is not all of it.
 */
async function successText(response: Response, tooLarge: () => Error): Promise<string> {
  if (
    !response.headers.has("content-encoding") &&
    Number(response.headers.get("content-length")) > SUCCESS_READ
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  const reader = response.body?.getReader();
  if (!reader) {
    return "";
  }
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return text + decoder.decode();
    }
    read += value.length;
    if (read > SUCCESS_READ) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    // A sequence cut by the chunk waits in the decoder for the rest of its bytes.
    text += decoder.decode(value, { stream: true });
  }
}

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
/** Inside a step: its idempotency key, unless `info` is given. */
export async function httpRequest(
  request: HttpRequest,
  info: StepInfo = stepInfo(),
): Promise<HttpResponse> {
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
  const answered = `${request.method} ${shownUrl(request.url)} answered ${response.status}`;
  if (!response.ok) {
    // What the service says is the reason of the failure.
    const answer = await answerStart(response);
    throw new Error(`${answered}${answer ? `: ${answer}` : ""}`);
  }
  const text = await successText(
    response,
    () => new Error(`${answered} with more than ${SUCCESS_READ} bytes`),
  );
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
