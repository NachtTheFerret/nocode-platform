import { QueryClient } from "@tanstack/react-query";

/** The generated client throws an Error with the HTTP status for any response other than 2xx. */
function isClientError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status < 500
  );
}

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // A 4xx answer will not change by asking again; a network or server error may.
        retry: (failureCount, error) => !isClientError(error) && failureCount < 3,
      },
    },
  });
}
