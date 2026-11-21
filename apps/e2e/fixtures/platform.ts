import { ADMIN_ORIGIN, API_ORIGIN } from "#fixtures/servers";

// The calls of the global setup and of the tests to the servers of the e2e, outside the page: the
// platform API, and the routes of the fake admin API that a test drives. Each one throws on any
// answer other than 2xx, with what came back: never a failed call read as an empty list.

/** A request in JSON to `url`: what it answered, parsed; undefined when it answered nothing. */
export async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${url} answered ${response.status}: ${text.slice(0, 500)}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

/** A call to the platform API, `path` under its root (`/projects`). */
export const call = <T>(method: string, path: string, body?: unknown) =>
  request<T>(method, `${API_ORIGIN}${path}`, body);

/** A call to the fake admin API about itself: `action` under `<prefix>/control` (`ok`, `requests`). */
export const control = <T>(method: string, prefix: string, action: string) =>
  request<T>(method, `${ADMIN_ORIGIN}/${prefix}/control/${action}`);

/**
 * Runs `body` between two calls of `forget`, which removes what it makes: first, for what a run
 * stopped halfway left, which throws as any step of the test; then whatever `body` did, which only
 * warns, so that it never hides the failure of `body` or fails a test that passed.
 */
export async function cleaning<T>(
  forget: () => Promise<unknown>,
  body: () => Promise<T>,
): Promise<T> {
  await forget();
  try {
    return await body();
  } finally {
    await forget().catch((error: unknown) => {
      console.warn(`The cleanup after the test failed: ${String(error)}`);
    });
  }
}
