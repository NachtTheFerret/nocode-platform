/** What every generated project gets next to its code: it depends on nothing of the platform. */
export const RUNTIME_SOURCE = `// What the code of the workflows uses: custom blocks, the calls of a step, the responses.
import type { StepInfo, WorkflowDb } from "@repo/workflow";
import type { z } from "zod";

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

/** A call of a step: a status that is no success is a failure, for its retries. */
export async function httpRequest(request: HttpRequest, info: StepInfo): Promise<HttpResponse> {
  const headers: Record<string, string> = { "idempotency-key": info.idempotencyKey };
  if (request.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    headers[name.toLowerCase()] = String(value);
  }
  const response = await fetch(request.url, {
    method: request.method,
    headers,
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(\`\${request.method} \${request.url} answered \${response.status}\`);
  }
  const isJson = response.headers.get("content-type")?.includes("json");
  return { status: response.status, body: isJson ? await response.json() : await response.text() };
}

/** What a workflow gives, as JSON: a date becomes the ISO string the response schema expects. */
export function toResponse(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
`;
