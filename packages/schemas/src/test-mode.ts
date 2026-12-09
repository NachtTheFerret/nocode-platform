// The test mode of an environment (revision 5, `/admin/v1/test`), as the platform relays it: what
// the console sends, checked by the API of the tool for Dev and by the relay of the browser for
// Local before the project is asked. The project checks it again: it says what it refuses.
import { z } from "zod";

import { adminBreakpointSchema } from "./admin";

/** As many breakpoints as the engine of a project keeps at most. */
export const MAX_TEST_BREAKPOINTS = 500;

/** At most this many emissions in a page of the test mode, as the project gives them. */
export const MAX_TEST_EMISSIONS = 100;

/** The breakpoints of an app, all of them at once. */
export const testBreakpointsSchema = z.object({
  breakpoints: z.array(adminBreakpointSchema).max(MAX_TEST_BREAKPOINTS),
});

/** A run of a workflow, with this input: « Relancer avec la même entrée ». */
export const testStartRunSchema = z.object({ workflow: z.string().min(1), input: z.unknown() });

/** A run stopped at a breakpoint let go on: to its end, or (`step`) to its next step. */
export const testResumeRunSchema = z.object({ step: z.boolean().optional() });

/** An event emitted as the code of the app would: « Envoyer un événement ». */
export const testEmitEventSchema = z.object({ event: z.string().min(1), payload: z.unknown() });

/** The emissions of the project: the last ones, or those after `after` (a `seq`). */
export const testEmissionsQuerySchema = z.object({
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_TEST_EMISSIONS).optional(),
});

export const TEST_REQUEST_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/**
 * A route of the app called as a client would: « Envoyer la requête ». Its path from the root of
 * the app; the project refuses one of its admin API, and a header fetch cannot send.
 */
export const testRequestSchema = z.object({
  method: z.enum(TEST_REQUEST_METHODS),
  path: z
    .string()
    .max(2048)
    .regex(/^\/(?!\/)/, "A path of the app, from its root"),
  headers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/), z.string().max(8192)).optional(),
  body: z.unknown().optional(),
});

export type TestRequest = z.infer<typeof testRequestSchema>;
