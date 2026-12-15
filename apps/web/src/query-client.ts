import { FAILED_DEPENDENCY } from "@repo/schemas";
import { QueryClient } from "@tanstack/react-query";

import { getListProjectsQueryKey } from "#src/api/generated/api";
import { followProjects } from "#src/lib/local/relay";

/** The generated client throws an Error with the HTTP status for any response other than 2xx. */
function isClientError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status < 500 &&
    // What the platform asked failed: an environment, a host. It may go through the next time.
    error.status !== FAILED_DEPENDENCY
  );
}

export function createQueryClient() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // A 4xx answer will not change by asking again; a network or server error may.
        retry: (failureCount, error) => !isClientError(error) && failureCount < 3,
      },
    },
  });
  // The relay of the browser tells Local from the list of the projects the pages read (ADR 0020).
  followProjects(queryClient, getListProjectsQueryKey());
  return queryClient;
}
