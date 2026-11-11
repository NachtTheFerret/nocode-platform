import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";

/**
 * Whether the API answers a request made to `host`, its Host header: an IP address, localhost or
 * a name under it, or a name of `allowed` (a leading dot takes its subdomains too). A page of
 * another site that a DNS rebinding points at 127.0.0.1 sends its own name, and is refused: the
 * same rule as the dev server of Vite. A request with no Host comes from no browser.
 */
export function isAllowedHost(host: string | undefined, allowed: readonly string[]) {
  if (host === undefined) {
    return true;
  }
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end > 0 && isIP(value.slice(1, end)) === 6;
  }
  const name = value.replace(/:\d*$/, "").replace(/\.$/, "");
  if (isIP(name) === 4 || name === "localhost" || name.endsWith(".localhost")) {
    return true;
  }
  return allowed.some(
    (entry) =>
      entry === name ||
      (entry.startsWith(".") && (name === entry.slice(1) || name.endsWith(entry))),
  );
}

/** Refuses, before any route, a request made under a name the API does not answer to. */
export function hostCheck(allowed: readonly string[]) {
  return (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    if (isAllowedHost(request.headers.host, allowed)) {
      next();
      return;
    }
    response.writeHead(403, { "content-type": "application/json; charset=utf-8" }).end(
      JSON.stringify({
        statusCode: 403,
        message: "This API answers on localhost, an IP address, or a name of ALLOWED_HOSTS",
      }),
    );
  };
}
