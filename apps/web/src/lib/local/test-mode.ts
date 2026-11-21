// The test mode of Local (ADR 0020): the routes `/admin/v1/test` of the project on this machine,
// called by this browser with the key it keeps, as the relay reads the rest. Never through the
// server of the tool.
import { requestOf } from "@repo/environment-reader";
import {
  type AdminEmission,
  type AdminTestAnswer,
  adminTestAnswerSchema,
  adminTestCreatedSchema,
  adminTestEmissionsSchema,
} from "@repo/schemas";
import type { z } from "zod";

import { localKey } from "#src/lib/local/key";

/** An API of Local: where this browser calls it. */
export interface LocalApi {
  applicationId: string;
  slug: string;
  name: string;
  url: string;
}

/** Where the test mode is: the project, and its Local, read by this browser. */
export interface LocalPlace {
  projectId: string;
  environmentId: string;
}

/** A refusal of the test mode: its status, and what the project said of it. */
class TestModeError extends Error {
  constructor(
    readonly status: number | undefined,
    message: string,
  ) {
    super(message);
    this.name = "TestModeError";
  }
}

/** What a failure of the test mode says: what the project said, or `fallback` for another one. */
export function testModeFailure(error: unknown, fallback: string) {
  return error instanceof TestModeError ? error.message : fallback;
}

/** At most this long for a call; a route of the app has its own 30 s inside. */
const TIMEOUT_MS = 35_000;

/**
 * Calls a route of the test mode with the key of this browser, as the relay reads the rest: no
 * redirect followed, which could carry the key to another host.
 */
async function call<Schema extends z.ZodType>(
  place: LocalPlace,
  api: LocalApi,
  method: "GET" | "POST" | "PUT",
  path: string,
  schema: Schema | undefined,
  body?: unknown,
): Promise<z.output<Schema>> {
  const key = localKey(place.projectId, place.environmentId);
  if (key === null) {
    throw new TestModeError(undefined, "Ce navigateur n'a pas la clé de votre projet local.");
  }
  const { headers, signal, redirect } = requestOf({ url: api.url, key }, TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${api.url.replace(/\/+$/, "")}/admin/v1/test/${path}`, {
      method,
      headers: {
        // The key and what is accepted: a key is there, never the page of a web app.
        ...(headers as Record<string, string>),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      signal,
      redirect,
    });
  } catch {
    throw new TestModeError(
      undefined,
      `${api.name} ne répond pas sur ${api.url} : lancez votre projet avec pnpm dev.`,
    );
  }
  // A redirect not followed: the browser tells neither its status (0) nor where it leads.
  if (response.type === "opaqueredirect") {
    throw new TestModeError(
      undefined,
      `${api.name} répond sur ${api.url} par une redirection, que le mode test ne suit pas : elle pourrait emporter la clé de ce navigateur. Donnez à Local l'adresse de l'API elle-même.`,
    );
  }
  const text = response.status === 204 ? "" : await response.text();
  let data: unknown;
  try {
    data = text === "" ? undefined : JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    throw new TestModeError(response.status, refusalOf(response.status, data, api));
  }
  return (schema ? schema.parse(data) : undefined) as z.output<Schema>;
}

/** What a refusal says, in French when the project says it in English. */
function refusalOf(status: number, data: unknown, api: LocalApi) {
  const message = (data as { message?: unknown } | undefined)?.message;
  const said = Array.isArray(message)
    ? message.join(" ; ")
    : typeof message === "string"
      ? message
      : "";
  if (status === 401) {
    return `${api.name} refuse la clé de ce navigateur : reliez votre projet local de nouveau.`;
  }
  if (status === 404 && said === "No test mode in production") {
    return `${api.name} tourne en production : le mode test n'y est pas.`;
  }
  if (status === 404 && said.startsWith("Cannot ")) {
    return `${api.name} n'a pas de mode test : régénérez le projet pour la révision 5 de l'API d'administration.`;
  }
  return said === ""
    ? `${api.name} a répondu ${status}.`
    : `${api.name} a répondu ${status} : ${said}`;
}

/** Emits an event the app knows, as its code would. The id of the emission. */
export async function emitEvent(place: LocalPlace, api: LocalApi, event: string, payload: unknown) {
  return (await call(place, api, "POST", "events", adminTestCreatedSchema, { event, payload })).id;
}

/** The emissions of the project: the last ones, or those after `after`. */
export function listEmissions(place: LocalPlace, api: LocalApi, after?: number) {
  return call(
    place,
    api,
    "GET",
    after === undefined ? "events" : `events?after=${after}`,
    adminTestEmissionsSchema,
  );
}

/** A run of a workflow of the app, with this input: « Relancer avec la même entrée ». */
export async function startRun(place: LocalPlace, api: LocalApi, workflow: string, input: unknown) {
  return (await call(place, api, "POST", "runs", adminTestCreatedSchema, { workflow, input })).id;
}

/** « Avancer le temps »: the sleep, the wait or the delay before a retry of the run ends now. */
export function advanceRun(place: LocalPlace, api: LocalApi, runId: string) {
  return call(place, api, "POST", `runs/${encodeURIComponent(runId)}/advance`, undefined);
}

/** « Réinitialiser la base »: the data of the project emptied, then its test data written. */
export function resetDatabase(place: LocalPlace, api: LocalApi) {
  return call(place, api, "POST", "reset", undefined);
}

/** A request to a route of the app, as a client would send it. */
export interface RouteRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
}

/** Calls a route of the app through its admin API, and gives back its answer. */
export function sendRequest(
  place: LocalPlace,
  api: LocalApi,
  request: RouteRequest,
): Promise<AdminTestAnswer> {
  return call(place, api, "POST", "request", adminTestAnswerSchema, request);
}

export type { AdminEmission };

const SENT_PREFIX = "nocode.local-sent";
/** The emissions this browser sent, remembered: at most so many, the latest. */
const MAX_SENT = 200;

/** The emissions sent from this browser, which the list says « envoyé par vous ». */
export function sentIds(environmentId: string): Set<string> {
  try {
    return new Set(
      JSON.parse(
        window.localStorage.getItem(`${SENT_PREFIX}.${environmentId}`) ?? "[]",
      ) as string[],
    );
  } catch {
    return new Set();
  }
}

export function rememberSent(environmentId: string, id: string) {
  const ids = [...sentIds(environmentId), id].slice(-MAX_SENT);
  try {
    window.localStorage.setItem(`${SENT_PREFIX}.${environmentId}`, JSON.stringify(ids));
  } catch {
    // This browser keeps nothing: the emission says « reçu ».
  }
}
