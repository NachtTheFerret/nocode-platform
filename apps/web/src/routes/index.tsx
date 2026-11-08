import { createFileRoute } from "@tanstack/react-router";

import { ApiStatus } from "#src/components/api-status";

export const Route = createFileRoute("/")({
  head: () => ({ meta: [{ title: "Home" }] }),
  component: HomePage,
});

function HomePage() {
  return (
    <>
      <h1 tabIndex={-1}>Home</h1>
      <ApiStatus />
    </>
  );
}
