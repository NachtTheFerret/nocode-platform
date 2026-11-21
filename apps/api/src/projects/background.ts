import type { LoggerService } from "@nestjs/common";

/** What is logged or told of a failure: its message, never its stack. */
export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Awaits `call`, whose failure takes nothing from what asked for it: it is logged as `failure`,
 * with its message, and what follows goes on.
 */
export async function bestEffort(
  logger: Pick<LoggerService, "warn">,
  failure: string,
  call: () => Promise<unknown>,
) {
  try {
    await call();
  } catch (error) {
    logger.warn(`${failure}: ${messageOf(error)}`);
  }
}

/**
 * Starts `call` without awaiting it, after the change that asks for it went through: its failure
 * is logged as `failure`, never left unhandled.
 */
export function inBackground(
  logger: Pick<LoggerService, "warn">,
  failure: string,
  call: () => Promise<unknown>,
) {
  void bestEffort(logger, failure, call);
}
