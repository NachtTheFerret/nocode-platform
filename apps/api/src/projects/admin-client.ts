import type { LookupFunction } from "node:net";

import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  ConflictException,
  type ExceptionFilter,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  type OnApplicationShutdown,
} from "@nestjs/common";
import {
  ADMIN_TIMEOUT_MS,
  AdminReader,
  type AdminTarget,
  connectionError,
  EnvironmentError,
  type Reading,
  RelayRefusal,
  requestOf,
  type Sent,
  type TestCall,
} from "@repo/environment-reader";
import { type AdminFeature, FAILED_DEPENDENCY } from "@repo/schemas";
import { type Dispatcher, errors, fetch } from "undici";
import type { z } from "zod";

import { type ApiEnv, ENV } from "#src/env";
import { environmentAgent, LOOKUP, RefusedAddress } from "#src/projects/addresses";

export { ADMIN_TIMEOUT_MS, EnvironmentError } from "@repo/environment-reader";

/** An environment is not the platform: what fails there is a 424, with what failed. */
@Catch(EnvironmentError)
export class EnvironmentErrorFilter implements ExceptionFilter {
  catch(error: EnvironmentError, host: ArgumentsHost) {
    // The response of Express, typed by what is used of it: its types are not a dependency.
    const response = host
      .switchToHttp()
      .getResponse<{ err?: unknown; status(code: number): { json(body: unknown): void } }>();
    // pino-http logs this error with the 424, instead of one of its own that says nothing of the
    // environment. Its message is the one the caller gets, which never holds the key.
    response.err = error;
    response.status(FAILED_DEPENDENCY).json({
      statusCode: FAILED_DEPENDENCY,
      problem: error.problem,
      message: error.message,
    });
  }
}

/**
 * A refusal of the reader as Nest answers it, with its status and its message; another error as
 * it is.
 */
export function httpErrorOf(error: unknown) {
  if (error instanceof RelayRefusal) {
    if (error.status === 403) {
      return new ForbiddenException(error.message);
    }
    if (error.status === 409) {
      return new ConflictException(error.message);
    }
    return error.status === 404
      ? new NotFoundException(error.message)
      : new BadRequestException(error.message);
  }
  return error;
}

/**
 * A body that stopped coming as undici says it: the connection was lost (its SocketError, a system
 * error such as ECONNRESET). A body that does not decompress is not.
 */
function lost(error: unknown) {
  const cause = (error as { cause?: unknown }).cause;
  return (
    cause instanceof errors.SocketError ||
    typeof (cause as { syscall?: unknown } | undefined)?.syscall === "string"
  );
}

/** An address the platform does not connect to: where the address of the environment led, and why. */
function blocked(target: AdminTarget, { address, reason }: RefusedAddress) {
  return new EnvironmentError(
    "blocked",
    `${target.url} leads to ${address}, an address the platform does not connect to: ${reason}`,
  );
}

/** The calls of the platform to the admin API of an environment, version 1, through undici. */
@Injectable()
export class AdminClient implements OnApplicationShutdown {
  /** What reads the admin APIs, with its caches: the health of the environments shares it. */
  readonly reader: AdminReader;
  /** Its connections, kept alive between calls, to the addresses ENVIRONMENT_ADDRESSES allows. */
  private readonly agent: Dispatcher;
  /** Those to the applications of Dev, on the machine of the executor. */
  private readonly devAgent: Dispatcher;

  constructor(@Inject(ENV) env: ApiEnv, @Inject(LOOKUP) lookup: LookupFunction) {
    this.agent = environmentAgent(env.ENVIRONMENT_ADDRESSES, lookup);
    this.devAgent = environmentAgent("any", lookup);
    this.reader = new AdminReader({
      transport: (target, url, sent) => this.call(target, url, sent),
      lost,
      timeoutMs: ADMIN_TIMEOUT_MS,
    });
  }

  /** Once the server no longer takes requests: the calls under way end, then their connections. */
  async onApplicationShutdown() {
    await Promise.all([this.agent.close(), this.devAgent.close()]);
  }

  private async call(target: AdminTarget, url: URL, sent?: Sent) {
    try {
      return await fetch(url, {
        dispatcher: target.dev ? this.devAgent : this.agent,
        ...requestOf(target, ADMIN_TIMEOUT_MS, sent),
      });
    } catch (error) {
      const cause = (error as { cause?: unknown }).cause;
      if (cause instanceof RefusedAddress) {
        throw blocked(target, cause);
      }
      throw connectionError(target, error, sent?.timeoutMs ?? ADMIN_TIMEOUT_MS);
    }
  }

  /** The revision of the environment and what it adds (AdminReader.meta). */
  meta(target: AdminTarget, options?: { fresh?: boolean }) {
    return this.reader.meta(target, options);
  }

  /** Whether a web app answers at `url`: the status of its page (AdminReader.probe). */
  probe(url: string) {
    return this.reader.probe(url);
  }

  /** The OpenAPI document an API serves at /docs-json, of Dev with `dev` (AdminReader.openApi). */
  openApi(url: string, options?: { dev?: boolean | undefined }) {
    return this.reader.openApi(url, options);
  }

  /** Forgets what the environments said of their revision: the next call asks again. */
  forget() {
    this.reader.forget();
  }

  /** The meta of the environment if it serves `feature`; an EnvironmentError `outdated` otherwise. */
  require(target: AdminTarget, feature: AdminFeature) {
    return this.reader.require(target, feature);
  }

  /** Its workflows, with its meta (AdminReader.workflows). */
  workflows(target: AdminTarget) {
    return this.reader.workflows(target);
  }

  /**
   * GETs `path` under /admin/v1, and gives the answer once `schema` reads it (AdminReader.get):
   * nothing there is a 404, a request the admin API refuses a 400.
   */
  async get<Schema extends z.ZodType>(
    target: AdminTarget,
    path: string,
    schema: Schema,
    options?: { query?: Record<string, string>; maxBytes?: number } & Reading,
  ): Promise<z.output<Schema>> {
    try {
      return await this.reader.get(target, path, schema, options);
    } catch (error) {
      throw httpErrorOf(error);
    }
  }

  /**
   * Calls a route of the test mode of an app (AdminReader.test): where it is open, a write sent
   * once; what the project refuses is a 400, a 404 or a 409 with what it says.
   */
  async test<Schema extends z.ZodType>(
    target: AdminTarget,
    path: string,
    call?: TestCall<Schema>,
  ): Promise<z.output<Schema>> {
    try {
      return await this.reader.test(target, path, call);
    } catch (error) {
      throw httpErrorOf(error);
    }
  }

  /**
   * Sends a write under /admin/v1, once (AdminReader.send): no table or row there is a 404, values
   * the project refuses a 400, writing closed there a 403.
   */
  async send<Schema extends z.ZodType>(
    target: AdminTarget,
    method: Sent["method"],
    path: string,
    body: unknown,
    schema: Schema,
  ): Promise<z.output<Schema>> {
    try {
      return await this.reader.send(target, method, path, body, schema);
    } catch (error) {
      throw httpErrorOf(error);
    }
  }

  /**
   * Sends an action of the operator on a run or a workflow (AdminReader.act, revision 10), once:
   * what the project refuses is a 400, a 404 or a 409 with what it says.
   */
  async act<Schema extends z.ZodType>(
    target: AdminTarget,
    path: string,
    call: { method?: "POST" | "PUT"; body?: unknown; schema: Schema },
  ): Promise<z.output<Schema>> {
    try {
      return await this.reader.act(target, path, call);
    } catch (error) {
      throw httpErrorOf(error);
    }
  }
}
