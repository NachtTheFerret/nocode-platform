import { localAnswer, rememberProjects } from "#src/lib/local/relay";

/**
 * The fetch of the generated client: a response other than 2xx throws, with its body as `info`
 * and its status, so that TanStack Query reports it as an error. The routes of an environment the
 * browser reads (Local, ADR 0020) are answered here, from the project on this machine, and never
 * reach the server of the tool.
 */
export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = (await localAnswer(url, options)) ?? (await fetch(url, options));
  const body = [204, 205, 304].includes(response.status) ? null : await response.text();
  const data = body ? (JSON.parse(body) as unknown) : {};
  if (!response.ok) {
    const error: Error & { info?: unknown; status?: number } = new Error();
    error.info = data;
    error.status = response.status;
    throw error;
  }
  rememberProjects(url, options, data);
  return data as T;
}
