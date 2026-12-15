import { FAILED_DEPENDENCY } from "@repo/schemas";

import { ExecutorError } from "#src/projects/executor-client";
import { type HostAnswer, type HostClient, reasonOf } from "#src/projects/repository-hosts";

/** A list of 100 requests is a few MB of JSON: past 16, the host is not answering one. */
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;

/**
 * The API of a host the tool mirrors (ADR 0029): how it is called with the token of the remote, and
 * what its failures are in the tool's words, the same whatever the host.
 */
export abstract class HostApi {
  /** The host's name, as messages say it: « GitHub ». */
  abstract readonly name: string;

  /** `api` is the address of the repository in the host's API, ending with a slash. */
  constructor(
    private readonly client: Pick<HostClient, "send">,
    private readonly api: URL,
    private readonly headers: Record<string, string>,
  ) {}

  /** The words of the host in an answer that refuses, each host with its own shape. */
  protected abstract saidIn(answer: HostAnswer): string;

  /** The answer to a call the host took, refusals of the request itself included (4xx). */
  protected async call(method: string, path: string, body?: unknown) {
    let answer: HostAnswer;
    try {
      answer = await this.client.send(
        method,
        new URL(path, this.api),
        this.headers,
        body,
        MAX_ANSWER_BYTES,
      );
    } catch (error) {
      throw new ExecutorError(
        FAILED_DEPENDENCY,
        "remote_unreachable",
        `${this.name} could not be asked: ${reasonOf(error)}`,
      );
    }
    if (answer.status === 401) {
      throw new ExecutorError(
        FAILED_DEPENDENCY,
        "remote_auth",
        `${this.name} refused the token of the repository`,
      );
    }
    if (answer.status === 403 || answer.status === 429) {
      // A token that may push but not open requests, or the limit of calls reached: the host's
      // words tell them apart.
      const said = this.saidIn(answer);
      throw new ExecutorError(
        FAILED_DEPENDENCY,
        "host_forbidden",
        `${this.name} refused the request: ${said}`,
        undefined,
        said || undefined,
      );
    }
    if (answer.status >= 500 || answer.text === null) {
      throw new ExecutorError(
        FAILED_DEPENDENCY,
        "remote_failed",
        `${this.name} failed: ${answer.text === null ? "an answer too large" : this.saidIn(answer)}`,
      );
    }
    return answer;
  }

  protected json<T>(answer: HostAnswer): T {
    return JSON.parse(answer.text!) as T;
  }

  /** A refusal the host gave, said as it gave it. */
  protected refusal(answer: HostAnswer) {
    const said = this.saidIn(answer);
    return new ExecutorError(
      409,
      "host_refused",
      `${this.name} refused: ${said}`,
      undefined,
      said || undefined,
    );
  }
}
