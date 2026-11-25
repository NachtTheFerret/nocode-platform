/**
 * The process that formats the files of the editor for the API (`Formatter`): oxfmt overflows
 * its native stack on code nested deep enough, which ends the process that runs it, and here that
 * is this one, never the API. It formats one file at a time, as the API sends them.
 *
 * Its own Rspack entry (rspack.config.ts); from the sources Node runs it as it is, so it imports
 * nothing of the app and only types with `import type`.
 */
import { format, type FormatConfig } from "oxfmt";

/** A file to format, as the API sends it. */
export interface FormatRequest {
  path: string;
  content: string;
  options: FormatConfig;
}

/** What the worker sends: that it is ready, then the answer to each request, in order. */
export type WorkerMessage =
  | { ready: true }
  | { code: string; errors: string[] }
  | { failed: string };

function answer(message: WorkerMessage) {
  process.send?.(message);
}

process.on("message", (request: FormatRequest) => {
  format(request.path, request.content, request.options).then(
    ({ code, errors }) => answer({ code, errors: errors.map((error) => error.message) }),
    (error: unknown) => answer({ failed: error instanceof Error ? error.message : String(error) }),
  );
});

// oxfmt loaded: what ends the process from now on is a file it formats.
answer({ ready: true });
