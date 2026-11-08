import { useCheckHealth } from "#src/api/generated/api";
import { LoadError, Loading } from "#src/components/load-state";

/** Whether the API and its dependencies answer, from its health check. */
export function ApiStatus() {
  const { data: health, isPending, isError, refetch } = useCheckHealth();

  if (isPending) {
    return <Loading>Checking the API…</Loading>;
  }
  // isError first: after a check that failed, data still holds the answer of the one before.
  if (isError) {
    return <LoadError onRetry={refetch}>The API or one of its dependencies is down.</LoadError>;
  }
  return <p>The API is up: {Object.keys(health.info ?? {}).join(", ")}.</p>;
}
