import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { EnvironmentProblem } from "@repo/schemas";
import type { z } from "zod";

/** Long enough for a server far away, short enough for a page that waits on it. */
export const ADMIN_TIMEOUT_MS = 5000;

/** Why the platform could not read an environment: it answers 502, with the problem. */
export class EnvironmentError extends Error {
  constructor(
    readonly problem: EnvironmentProblem,
    message: string,
  ) {
    super(message);
    this.name = "EnvironmentError";
  }
}

/** An environment is not the platform: what fails there is a 502, with what failed. */
@Catch(EnvironmentError)
export class EnvironmentErrorFilter implements ExceptionFilter {
  catch(error: EnvironmentError, host: ArgumentsHost) {
    // The response of Express, typed by what is used of it: its types are not a dependency.
    host
      .switchToHttp()
      .getResponse<{ status(code: number): { json(body: unknown): void } }>()
      .status(502)
      .json({ statusCode: 502, problem: error.problem, message: error.message });
  }
}

export interface AdminTarget {
  /** The address of the API, without /admin/v1. */
  url: string;
  key: string;
}

/** The calls of the platform to the admin API of an environment, version 1. */
@Injectable()
export class AdminClient {
  /**
   * GETs `path` under /admin/v1, and gives the answer once `schema` reads it. `resource`: a 404
   * means that this run or step does not exist, rather than an admin API closed.
   */
  async get<Schema extends z.ZodType>(
    target: AdminTarget,
    path: string,
    schema: Schema,
    { query = {}, resource = false }: { query?: Record<string, string>; resource?: boolean } = {},
  ): Promise<z.output<Schema>> {
    const url = new URL(`${target.url}/admin/v1/${path}`);
    for (const [name, value] of Object.entries(query)) {
      url.searchParams.set(name, value);
    }
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { authorization: `Bearer ${target.key}`, accept: "application/json" },
        signal: AbortSignal.timeout(ADMIN_TIMEOUT_MS),
        // A redirect could carry the key to another host: it is not followed, but said.
        redirect: "manual",
      });
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === "TimeoutError";
      throw new EnvironmentError(
        "unreachable",
        timedOut
          ? `${target.url} did not answer within ${ADMIN_TIMEOUT_MS / 1000} s`
          : `${target.url} cannot be reached: ${causeOf(error)}`,
      );
    }
    if (response.status === 401) {
      throw new EnvironmentError("refused", "The admin API refuses this key");
    }
    if (response.status === 404) {
      if (resource) {
        throw new NotFoundException(`Nothing at ${path} in this environment`);
      }
      throw new EnvironmentError("closed", "The admin API is closed: no ADMIN_API_KEY in its .env");
    }
    if (response.status >= 300 && response.status < 400) {
      throw new EnvironmentError(
        "failed",
        `The admin API answered ${response.status}, a redirect to ${response.headers.get("location")}: the platform does not follow it, give the address it redirects to`,
      );
    }
    if (!response.ok) {
      throw new EnvironmentError("failed", `The admin API answered ${response.status}`);
    }
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
      throw new EnvironmentError(
        "incompatible",
        `The answer of ${path} does not follow version 1 of the admin API`,
      );
    }
    return parsed.data;
  }
}

/** What fetch says of a failed connection: its cause holds the system error. */
function causeOf(error: unknown) {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  return cause?.code ?? cause?.message ?? (error instanceof Error ? error.message : String(error));
}
