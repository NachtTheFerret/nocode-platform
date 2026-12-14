import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The crumb « Projets » names the list of projects, which is the home page: an address typed, or
 * an old link, to /projects leads there.
 */
export const Route = createFileRoute("/projects/")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
